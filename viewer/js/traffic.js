// Simulated street traffic, pedestrians, and fallback TRAX along OSM paths (life.json).
// Upgraded with Salt Lake City rush-hour volume curve, night headlights/taillights,
// and automatic TRAX yielding whenever live UTA transit feeds are active.

const CARS = ["#c9493b", "#e8e2d4", "#2f5d8a", "#3a3f47", "#d9a441", "#6f8f4e", "#9aa3ad", "#7a3b52", "#e8e2d4", "#2b2e33"];
const SHIRTS = ["#c9493b", "#3f6fa3", "#e0b04a", "#5d8a4f", "#e8e2d4", "#8c5aa0", "#2d3138", "#d97845"];
const SKIN = ["#f0c9a0", "#c99572", "#8d5a3b", "#e5b48a"];
const rnd = (a) => a[Math.floor(Math.random() * a.length)];

// Realistic diurnal traffic multiplier (morning peak ~8:00, evening peak ~17:30, quiet overnight).
function trafficVolumeFactor() {
  const now = new Date();
  const hr = now.getHours() + now.getMinutes() / 60;
  const am = Math.exp(-(((hr - 8.1) / 1.9) ** 2)) * 0.55;
  const pm = Math.exp(-(((hr - 17.4) / 2.4) ** 2)) * 0.7;
  const day = hr >= 7 && hr <= 21 ? 0.55 : 0.22;
  return Math.min(1.25, day + am + pm);
}

export function createTraffic(host, geo, data, atmo, liveTransitActiveFn = () => false) {
  const KIND = Object.fromEntries(data.kinds.map((k, i) => [k, i]));
  const PPM = data.ppm || geo.ppm;
  const proj = (e, n, u) => {
    const p = geo.enuToPx(e, n, u);
    return [p[0], p[1]];
  };
  const groundDir = (dx, dy) => geo.dirPxToGround(dx, dy);
  const toward = geo.toward;

  // Decode delta-encoded polylines: [kind, oneway, startNode, endNode, [x0, y0, dx, dy, ...], hiddenSpans?]
  const ways = data.ways.map((w) => {
    const f = w[4];
    const n = f.length / 2;
    const pts = new Float32Array(f.length);
    const cum = new Float32Array(n);
    let x = f[0], y = f[1];
    pts[0] = x; pts[1] = y;
    for (let i = 1; i < n; i++) {
      x += f[2 * i];
      y += f[2 * i + 1];
      pts[2 * i] = x;
      pts[2 * i + 1] = y;
      cum[i] = cum[i - 1] + Math.hypot(pts[2 * i] - pts[2 * i - 2], pts[2 * i + 1] - pts[2 * i - 1]);
    }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < n; i++) {
      x0 = Math.min(x0, pts[2 * i]); x1 = Math.max(x1, pts[2 * i]);
      y0 = Math.min(y0, pts[2 * i + 1]); y1 = Math.max(y1, pts[2 * i + 1]);
    }
    return { kind: w[0], oneway: !!w[1], a: w[2], b: w[3], pts, cum, len: cum[n - 1], hidden: w[5] || [], box: [x0, y0, x1, y1] };
  });

  const nodes = new Map();
  ways.forEach((w, i) => {
    for (const [node, end] of [[w.a, 0], [w.b, 1]]) {
      if (node >= 0) {
        if (!nodes.has(node)) nodes.set(node, []);
        nodes.get(node).push([i, end]);
      }
    }
  });

  const CELL = 768;
  const grid = new Map();
  ways.forEach((w, i) => {
    for (let cx = Math.floor(w.box[0] / CELL); cx <= Math.floor(w.box[2] / CELL); cx++) {
      for (let cy = Math.floor(w.box[1] / CELL); cy <= Math.floor(w.box[3] / CELL); cy++) {
        const k = `${cx},${cy}`;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(i);
      }
    }
  });

  const family = (k) => (k === KIND.rail ? "rail" : k === KIND.foot ? "foot" : "road");
  const DENSITY = [15, 11, 3.8, 1.8, 5.5, 0.2];
  const SPEED = [27, 15, 10, 6, 1.35, 13];

  const layer = host.createCanvasLayer("traffic", 440, false);
  const g = layer.ctx;
  let agents = [];
  let on = false;
  let raf = 0;
  let last = 0;

  const visibleWays = (v) => {
    const seen = new Set();
    const out = [];
    for (let cx = Math.floor(v.x0 / CELL); cx <= Math.floor(v.x1 / CELL); cx++) {
      for (let cy = Math.floor(v.y0 / CELL); cy <= Math.floor(v.y1 / CELL); cy++) {
        for (const i of grid.get(`${cx},${cy}`) || []) {
          if (seen.has(i)) continue;
          seen.add(i);
          const bx = ways[i].box;
          if (bx[2] >= v.x0 && bx[0] <= v.x1 && bx[3] >= v.y0 && bx[1] <= v.y1) out.push(i);
        }
      }
    }
    return out;
  };

  const at = (wy, s) => {
    const c = wy.cum;
    let lo = 0, hi = c.length - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (c[m] <= s) lo = m; else hi = m;
    }
    const seg = c[hi] - c[lo] || 1;
    const t = Math.min(Math.max((s - c[lo]) / seg, 0), 1);
    const p = wy.pts;
    const dx = p[2 * hi] - p[2 * lo];
    const dy = p[2 * hi + 1] - p[2 * lo + 1];
    return [p[2 * lo] + dx * t, p[2 * lo + 1] + dy * t, dx, dy];
  };

  const hiddenAt = (wy, s) => {
    const sp = wy.hidden;
    for (let i = 0; i < sp.length; i += 2) {
      if (s >= sp[i] && s <= sp[i + 1]) return true;
    }
    return false;
  };

  function spawn(pool, total, fadeIn = true) {
    let r = Math.random() * total;
    for (const [i, weight] of pool) {
      if ((r -= weight) > 0) continue;
      const wy = ways[i];
      const fam = family(wy.kind);
      const dir = wy.oneway || Math.random() < 0.5 ? 1 : -1;
      const a = {
        way: i, s: Math.random() * wy.len, dir, fam,
        alpha: fadeIn ? 0 : 1, fade: 1,
        speed: SPEED[wy.kind] * PPM * (0.8 + Math.random() * 0.4),
        phase: Math.random() * 10,
      };
      if (fam === "road") {
        a.color = rnd(CARS);
        a.len = Math.random() < 0.08 ? 7.5 : 4.4;
        a.wid = a.len > 5 ? 2.3 : 1.85;
        a.hgt = a.len > 5 ? 2.6 : 1.45;
      } else if (fam === "foot") {
        a.color = rnd(SHIRTS);
        a.skin = rnd(SKIN);
        a.side = (Math.random() - 0.5) * 2.4;
      } else {
        a.cars = 2 + (Math.random() < 0.4 ? 1 : 0);
      }
      return a;
    }
    return null;
  }

  function advance(a, dt) {
    let wy = ways[a.way];
    a.s += a.dir * a.speed * dt;
    while (a.s < 0 || a.s > wy.len) {
      const end = a.s > wy.len ? 1 : 0;
      const node = end ? wy.b : wy.a;
      const over = end ? a.s - wy.len : -a.s;
      const options = (nodes.get(node) || []).filter(
        ([j, e]) => j !== a.way && family(ways[j].kind) === a.fam && !(ways[j].oneway && e === 1),
      );
      if (node < 0 || !options.length) {
        a.fade = -1;
        a.s = Math.min(Math.max(a.s, 0), wy.len);
        return;
      }
      const [j, e] = options[Math.floor(Math.random() * options.length)];
      a.way = j;
      wy = ways[j];
      a.dir = e === 0 ? 1 : -1;
      a.s = e === 0 ? over : wy.len - over;
      if (a.fam === "road") a.speed = SPEED[wy.kind] * PPM * (0.8 + Math.random() * 0.4);
    }
  }

  function poly(p) {
    g.beginPath();
    g.moveTo(p[0][0], p[0][1]);
    for (let i = 1; i < p.length; i++) g.lineTo(p[i][0], p[i][1]);
    g.closePath();
    g.fill();
  }

  const shade = (hex, f) => {
    const n = parseInt(hex.slice(1), 16);
    return `rgb(${(((n >> 16) & 255) * f) | 0},${(((n >> 8) & 255) * f) | 0},${((n & 255) * f) | 0})`;
  };

  function box(cx, cy, fe, fn, L, W, Hh, k, top, side, front) {
    const re = fn, rn = -fe;
    const corners = [[L / 2, W / 2], [L / 2, -W / 2], [-L / 2, -W / 2], [-L / 2, W / 2]].map(
      ([a, b]) => [fe * a + re * b, fn * a + rn * b],
    );
    const P = (e, n, u) => {
      const q = proj(e, n, u);
      return [cx + q[0] * k, cy + q[1] * k];
    };
    const base = corners.map(([e, n]) => P(e, n, 0));
    const roof = corners.map(([e, n]) => P(e, n, Hh));
    g.fillStyle = "rgba(20, 16, 10, .32)";
    poly(corners.map(([e, n]) => P(e + 0.5, n - 0.5, 0)));
    for (let i = 0; i < 4; i++) {
      const [e0, n0] = corners[i];
      const [e1, n1] = corners[(i + 1) % 4];
      const ne = n1 - n0, nn = -(e1 - e0);
      if (ne * toward[0] + nn * toward[1] <= 0) continue;
      g.fillStyle = i === 0 ? front : side;
      poly([base[i], base[(i + 1) % 4], roof[(i + 1) % 4], roof[i]]);
    }
    g.fillStyle = top;
    poly(roof);
    return roof;
  }

  function draw(a, v, t, nightFactor) {
    const wy = ways[a.way];
    g.globalAlpha = Math.max(0, Math.min(1, a.alpha));
    if (a.fam === "rail") {
      for (let c = 0; c < a.cars; c++) {
        const s = a.s - a.dir * c * 30 * PPM;
        if (s < 0 || s > wy.len || hiddenAt(wy, s)) continue;
        const [x, y, dx, dy] = at(wy, s);
        const [fe0, fn0] = groundDir(dx * a.dir, dy * a.dir);
        const m = Math.hypot(fe0, fn0) || 1;
        box(x * v.k - v.ox, y * v.k - v.oy, fe0 / m, fn0 / m, 28, 2.65, 3.6, v.k, "#d7d9d6", "#a8abaa", "#00539f");
      }
      return;
    }
    if (hiddenAt(wy, a.s)) return;
    const [x, y, dx, dy] = at(wy, a.s);
    let [fe, fn] = groundDir(dx * a.dir, dy * a.dir);
    const m = Math.hypot(fe, fn) || 1;
    fe /= m; fn /= m;
    let cx = x * v.k - v.ox;
    let cy = y * v.k - v.oy;

    if (a.fam === "road") {
      const lane = wy.oneway ? 0 : (wy.kind === KIND.motorway ? 5.5 : 1.9);
      const o = proj(fn * lane, -fe * lane, 0);
      cx += o[0] * v.k;
      cy += o[1] * v.k;

      // Headlights & taillights after dark
      if (nightFactor > 0.15) {
        const P = (e, n, u) => { const q = proj(e, n, u); return [cx + q[0] * v.k, cy + q[1] * v.k]; };
        const re = fn, rn = -fe;
        const fL = P(fe * (a.len * 0.5), fn * (a.len * 0.5), 0.5);
        const beam1 = P(fe * (a.len * 0.5 + 8.5) + re * 2.2, fn * (a.len * 0.5 + 8.5) + rn * 2.2, 0.2);
        const beam2 = P(fe * (a.len * 0.5 + 8.5) - re * 2.2, fn * (a.len * 0.5 + 8.5) - rn * 2.2, 0.2);
        g.fillStyle = `rgba(255, 240, 195, ${(0.28 * nightFactor).toFixed(2)})`;
        poly([fL, beam1, beam2]);

        const tail = P(-fe * (a.len * 0.55), -fn * (a.len * 0.55), 0.7);
        g.fillStyle = `rgba(255, 62, 48, ${(0.72 * nightFactor).toFixed(2)})`;
        g.beginPath();
        g.arc(tail[0], tail[1], Math.max(1.2, 1.3 * v.k * PPM * 0.3), 0, Math.PI * 2);
        g.fill();
      }

      const roof = box(cx, cy, fe, fn, a.len, a.wid, a.hgt, v.k, a.color, shade(a.color, 0.62), shade(a.color, 0.78));
      if (v.k >= 0.7 && a.len < 5) {
        g.fillStyle = "rgba(30, 38, 48, .75)";
        const mid = (p, q, f) => [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f];
        poly([roof[0], roof[1], mid(roof[1], roof[2], 0.3), mid(roof[0], roof[3], 0.3)]);
      }
    } else {
      const o = proj(fn * a.side, -fe * a.side, 0);
      cx += o[0] * v.k;
      cy += o[1] * v.k;
      const s = v.k * PPM;
      const step = Math.sin(t * 9 + a.phase) > 0 ? 1 : 0;
      const px = (x0, y0, ww, hh, c) => { g.fillStyle = c; g.fillRect(cx + x0 * s, cy + y0 * s, ww * s, hh * s); };
      g.fillStyle = "rgba(20, 16, 10, .3)";
      g.beginPath();
      g.ellipse(cx, cy, 0.45 * s, 0.22 * s, 0, 0, Math.PI * 2);
      g.fill();
      px(-0.25, -0.75, 0.2, 0.75 - step * 0.1, "#3b3a3f");
      px(0.05, -0.75, 0.2, 0.65 + step * 0.1, "#3b3a3f");
      px(-0.3, -1.35, 0.6, 0.65, a.color);
      px(-0.18, -1.7, 0.36, 0.36, a.skin);
    }
  }

  function frame(now) {
    raf = on ? requestAnimationFrame(frame) : 0;
    const dt = Math.min((now - (last || now)) / 1000, 0.1);
    last = now;
    if (host.isZooming()) return;

    const v = host.visibleImageBounds(80);
    layer.clear();
    if (v.z < host.DZ - 3) {
      agents = [];
      return;
    }

    const showPeople = v.z >= host.DZ - 1.5;
    const suppressSimRail = liveTransitActiveFn();
    const vol = trafficVolumeFactor();
    const pool = [];
    let total = 0;

    for (const i of visibleWays(v)) {
      const wy = ways[i];
      if (wy.kind === KIND.foot && !showPeople) continue;
      if (wy.kind === KIND.rail && suppressSimRail) continue;
      const mult = wy.kind === KIND.foot || wy.kind === KIND.rail ? 1 : vol;
      const weight = (wy.len * DENSITY[wy.kind] * mult) / 1000;
      pool.push([i, weight]);
      total += weight;
    }

    const target = Math.min(Math.round(total), 850);
    agents = agents.filter((a) => {
      if (a.fam === "foot" && !showPeople) return false;
      if (a.fam === "rail" && suppressSimRail) return false;
      const [x, y] = at(ways[a.way], a.s);
      const inView = x >= v.x0 && x <= v.x1 && y >= v.y0 && y <= v.y1;
      return a.alpha > 0 || a.fade > 0 ? inView || a.fade < 0 : false;
    });

    const settled = agents.length > target / 2;
    while (agents.length < target && pool.length) {
      const a = spawn(pool, total, settled);
      if (a) agents.push(a); else break;
    }
    if (agents.length > target + 20) agents.length = target;

    for (const a of agents) {
      advance(a, dt);
      a.alpha = Math.min(1, a.alpha + a.fade * dt * 2.5);
      a.y = at(ways[a.way], a.s)[1];
    }
    agents = agents.filter((a) => a.alpha > 0 || a.fade > 0);
    agents.sort((p, q) => p.y - q.y);

    const t = now / 1000;
    const nightFactor = atmo?.state?.enabled ? atmo.state.nightFactor : 0;
    for (const a of agents) draw(a, v, t, nightFactor);
    g.globalAlpha = 1;
  }

  return {
    enable(v) {
      on = Boolean(v);
      layer.setVisible(on);
      if (on && !raf) { last = 0; raf = requestAnimationFrame(frame); }
      if (!on) { agents = []; layer.clear(); }
    },
  };
}
