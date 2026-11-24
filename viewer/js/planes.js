// Live aircraft overhead around KSLC from /api/planes (adsb.fi open data).
// Drawn at true 3D altitude with ground shadow directly beneath on the valley floor,
// scaled by ICAO aircraft type and painted with airline liveries. Click any plane for route info.

const FT_TO_M = 0.3048;
const KN_TO_MPS = 0.514444;
const FPM_TO_MPS = 0.00508;
const CEIL_MSL_M = 6700; // ~22,000 ft MSL (~17,700 ft AGL over SLC)

const HELI_TYPES = new Set([
  "B06", "B407", "B429", "R44", "R66", "EC35", "EC30", "EC45", "AS50", "AS55",
  "H125", "H130", "H135", "H145", "S76", "A109", "A139", "B412", "UH60", "MD52", "EC20",
]);
const LIGHT_RE = /^(C1[5-9]\d|C2[0-9]\d|C208|PA\d\d|P28A|P28R|SR2\d|DA4\d|DA20|BE3\d|M20P|PC12|TBM\d|P06T)$/;

// Tail/accent colors for major KSLC carriers + medical/cargo operators
const TAIL_COLORS = {
  DAL: "#c01933", SKW: "#1b3f8b", SWA: "#304cb2", UAL: "#1b3f8b", AAL: "#9da6ab",
  ASA: "#01426a", QXE: "#01426a", JBU: "#2e5aac", FFT: "#2f7d3a", NKS: "#f6e500",
  FDX: "#4d148c", UPS: "#4a2c1c", MXY: "#00a9ce", AAY: "#f7a800", KLM: "#00a1de",
  AFR: "#002157", AMX: "#0b2343", ACA: "#d22630", WJA: "#00a1b2",
};

// [lengthM, spanM, isWidebody]
const AIRCRAFT_DIM = {
  A220: [37, 35], BCS1: [35, 35.1], BCS3: [38.7, 35.1],
  A319: [33.8, 35.8], A320: [37.6, 35.8], A321: [44.5, 35.8], A20N: [37.6, 35.8], A21N: [44.5, 35.8],
  B737: [33.6, 35.8], B738: [39.5, 35.8], B739: [42.1, 35.8], B38M: [39.5, 35.9], B39M: [42.2, 35.9],
  B752: [47.3, 38], B753: [54.4, 38], B763: [54.9, 47.6, 1], B764: [61.4, 51.9, 1],
  B772: [63.7, 60.9, 1], B77W: [73.9, 64.8, 1], B788: [57, 60.1, 1], B789: [62.8, 60.1, 1],
  A332: [58.8, 60.3, 1], A333: [63.7, 60.3, 1], A339: [63.7, 64, 1], A359: [66.8, 64.8, 1],
  E170: [29.9, 26], E75L: [31.7, 26], E75S: [31.7, 26], E190: [36.2, 28.7],
  CRJ2: [26.8, 21.2], CRJ7: [32.3, 23.2], CRJ9: [36.2, 24.9],
};

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

export function createPlanes(host, geo, openCard, onCountChange) {
  const layer = host.createCanvasLayer("planes", 460, false);
  const g = layer.ctx;
  const planes = new Map();
  const routeCache = new Map();
  let screenHits = [];
  let enabled = true;
  let clockOffset = 0;
  let raf = 0;
  let pollTimer = 0;
  let apiAvailable = true;

  function kindOf(r) {
    if (HELI_TYPES.has(r.t) || r.c === "A7" || (!r.t && !r.c && r.gs < 55 && !r.gnd)) return "heli";
    if (LIGHT_RE.test(r.t) || r.c === "A1") return "light";
    return "jet";
  }

  function dimsOf(r) {
    if (AIRCRAFT_DIM[r.t]) return AIRCRAFT_DIM[r.t];
    const k = kindOf(r);
    if (k === "heli") return [13.5, 11.5];
    if (k === "light") return [8.5, 11];
    if (r.c === "A5") return [64, 61, 1];
    if (r.c === "A4") return [47, 38];
    if (r.c === "A2") return [18, 18];
    return [37, 35];
  }

  function rawState(p, now) {
    const r = p.r;
    const dt = Math.min(45, Math.max(0, (now - r.at) / 1000));
    const v = (r.gs || 0) * KN_TO_MPS;
    const rad = (r.trk || 0) * Math.PI / 180;
    const dn = Math.cos(rad) * v * dt;
    const de = Math.sin(rad) * v * dt;
    const lat = r.lat + dn / 111132;
    const lon = r.lon + de / (111320 * Math.cos(r.lat * Math.PI / 180));
    const altM = Math.max(1290, r.alt * FT_TO_M + (r.vr || 0) * FPM_TO_MPS * dt);
    return { lat, lon, altM, trk: r.trk || 0 };
  }

  function currentPos(p, now) {
    const cur = rawState(p, now);
    if (p.off) {
      const f = Math.exp(-(now - p.offT) / 1800);
      if (f < 0.01) {
        p.off = null;
      } else {
        cur.lat += p.off[0] * f;
        cur.lon += p.off[1] * f;
        cur.altM += p.off[2] * f;
      }
    }
    return cur;
  }

  async function poll() {
    if (!enabled || document.hidden) return;
    try {
      const res = await fetch("/api/planes", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = await res.json();
      apiAvailable = true;
      clockOffset = (j.now || Date.now()) - Date.now();
      const now = Date.now() + clockOffset;
      const seen = new Set();

      for (const a of j.ac || []) {
        if (typeof a.lat !== "number" || typeof a.lon !== "number" || typeof a.alt !== "number") continue;
        if (a.alt * FT_TO_M > CEIL_MSL_M) continue;
        seen.add(a.h);
        let p = planes.get(a.h);
        const before = p ? currentPos(p, now) : null;
        if (!p) planes.set(a.h, (p = { h: a.h }));
        p.r = { ...a, at: (j.now || Date.now()) - (a.age || 0) * 1000 };
        if (before) {
          const after = rawState(p, now);
          const dLat = before.lat - after.lat;
          const dLon = before.lon - after.lon;
          const dAlt = before.altM - after.altM;
          if (Math.hypot(dLat * 111132, dLon * 84000) < 3500) {
            p.off = [dLat, dLon, dAlt];
            p.offT = now;
          }
        }
      }
      for (const [h, p] of planes) {
        if (!seen.has(h) && now - p.r.at > 30e3) planes.delete(h);
      }
      onCountChange?.(planes.size, true);
    } catch {
      apiAvailable = false;
      onCountChange?.(planes.size, false);
    }
  }

  async function lookupRoute(callsign) {
    if (!callsign) return null;
    if (routeCache.has(callsign)) return routeCache.get(callsign);
    try {
      const r = await fetch(`https://api.adsbdb.com/v0/callsign/${encodeURIComponent(callsign)}`);
      if (!r.ok) { routeCache.set(callsign, null); return null; }
      const d = (await r.json())?.response?.flightroute || null;
      routeCache.set(callsign, d);
      return d;
    } catch {
      return null;
    }
  }

  async function openPlaneCard(p) {
    const r = p.r;
    const cs = r.f || r.r || r.h.toUpperCase();
    const agl = Math.max(0, Math.round(r.alt - 4226));
    const renderBody = (route) => {
      const routeHtml = route
        ? `<p><strong>${esc(route.origin?.iata_code || route.origin?.icao_code || "?")}</strong> ${esc(route.origin?.municipality || "")} → <strong>${esc(route.destination?.iata_code || route.destination?.icao_code || "?")}</strong> ${esc(route.destination?.municipality || "")}</p>`
        : "";
      return `${routeHtml}`
        + `<p>${esc(r.desc || r.t || "Aircraft")}${r.r ? ` · ${esc(r.r)}` : ""}</p>`
        + `<p>${r.gnd ? "On ground at KSLC" : `${r.alt.toLocaleString()} ft MSL (~${agl.toLocaleString()} ft AGL)`} · ${Math.round(r.gs)} kt${r.vr ? ` · ${r.vr > 0 ? "+" : ""}${r.vr} fpm` : ""}</p>`
        + (r.op ? `<p>${esc(r.op)}</p>` : "")
        + `<p><a href="https://globe.adsb.fi/?icao=${encodeURIComponent(r.h)}" target="_blank" rel="noopener">Track on adsb.fi ↗</a>${r.f ? ` · <a href="https://www.flightaware.com/live/flight/${encodeURIComponent(r.f)}" target="_blank" rel="noopener">FlightAware ↗</a>` : ""}</p>`
        + `<p class="meta">Live ADS-B position via adsb.fi, refreshed every 6 seconds.</p>`;
    };

    openCard({
      kicker: kindOf(r) === "heli" ? "Helicopter" : "Live Flight",
      title: cs,
      body: renderBody(routeCache.get(r.f) || null),
    });

    if (r.f && !routeCache.has(r.f)) {
      const route = await lookupRoute(r.f);
      if (route) {
        openCard({
          kicker: kindOf(r) === "heli" ? "Helicopter" : "Live Flight",
          title: cs,
          body: renderBody(route),
        });
      }
    }
  }

  host.onMapClick(30, ({ sx, sy }) => {
    if (!enabled) return false;
    let best = null;
    let bestD = 22;
    for (const hit of screenHits) {
      const d = Math.hypot(sx - hit.x, sy - hit.y);
      if (d < bestD) { bestD = d; best = hit.p; }
    }
    if (best) {
      openPlaneCard(best);
      return true;
    }
    return false;
  });

  function drawAircraft(p, pos, v, now) {
    const r = p.r;
    const [ix, iy] = geo.latLonMslToPx(pos.lat, pos.lon, pos.altM);
    const [gx, gy] = geo.latLonToPx(pos.lat, pos.lon, 0);
    const sx = ix * v.k - v.ox;
    const sy = iy * v.k - v.oy;
    const shx = gx * v.k - v.ox;
    const shy = gy * v.k - v.oy;

    if (sx < -60 || sy < -60 || sx > v.w + 60 || sy > v.h + 60) return;

    const rad = (pos.trk || 0) * Math.PI / 180;
    const fe = Math.sin(rad);
    const fn = Math.cos(rad);
    const re = fn;
    const rn = -fe;

    const kind = kindOf(r);
    const [L0, S0] = dimsOf(r);
    // Keep aircraft clearly visible even at valley-overview zooms
    const minScale = Math.max(1, 0.42 / Math.max(0.05, v.k * geo.ppm));
    const L = L0 * minScale;
    const S = S0 * minScale;

    const pt = (cx, cy, a, b, u = 0) => {
      const q = geo.enuToPx(fe * a + re * b, fn * a + rn * b, u);
      return [cx + q[0] * v.k, cy + q[1] * v.k];
    };
    const poly = (pts) => {
      g.beginPath();
      g.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
      g.closePath();
      g.fill();
    };

    // Ground shadow directly beneath the aircraft
    if (!r.gnd && shx > -60 && shy > -60 && shx < v.w + 60 && shy < v.h + 60) {
      g.fillStyle = "rgba(12, 16, 22, 0.22)";
      const shWing = [
        pt(shx, shy, L * 0.14, 0),
        pt(shx, shy, -L * 0.16, S * 0.5),
        pt(shx, shy, -L * 0.28, S * 0.46),
        pt(shx, shy, -L * 0.12, 0),
        pt(shx, shy, -L * 0.28, -S * 0.46),
        pt(shx, shy, -L * 0.16, -S * 0.5),
      ];
      poly(shWing);
      g.beginPath();
      g.moveTo(...pt(shx, shy, L * 0.5, 0));
      g.lineTo(...pt(shx, shy, -L * 0.5, 0));
      g.strokeStyle = "rgba(12, 16, 22, 0.22)";
      g.lineWidth = Math.max(1.5, L * 0.11 * v.k * geo.ppm);
      g.lineCap = "round";
      g.stroke();
    }

    const airline = /^[A-Z]{3}\d/.test(r.f || "") ? r.f.slice(0, 3) : "";
    const tailCol = TAIL_COLORS[airline] || (kind === "heli" ? "#c83228" : "#3a5a78");

    if (kind === "heli") {
      // Helicopter fuselage + tail boom + spinning rotor
      g.fillStyle = "#f4f2ec";
      poly([
        pt(sx, sy, L * 0.42, 0, 1.5),
        pt(sx, sy, L * 0.1, L * 0.16, 1.5),
        pt(sx, sy, -L * 0.22, L * 0.11, 1.5),
        pt(sx, sy, -L * 0.55, 0, 2),
        pt(sx, sy, -L * 0.22, -L * 0.11, 1.5),
        pt(sx, sy, L * 0.1, -L * 0.16, 1.5),
      ]);
      const ang = (now * 0.022) % (Math.PI * 2);
      const rLen = S * 0.52;
      g.strokeStyle = "rgba(35, 40, 48, 0.72)";
      g.lineWidth = 1.4;
      for (const a0 of [ang, ang + Math.PI / 2]) {
        const p1 = pt(sx, sy, Math.cos(a0) * rLen, Math.sin(a0) * rLen, 3.2);
        const p2 = pt(sx, sy, -Math.cos(a0) * rLen, -Math.sin(a0) * rLen, 3.2);
        g.beginPath();
        g.moveTo(p1[0], p1[1]);
        g.lineTo(p2[0], p2[1]);
        g.stroke();
      }
    } else {
      // Swept wings
      const sweep = kind === "light" ? -0.02 : -0.22;
      g.fillStyle = "#d9dee4";
      poly([
        pt(sx, sy, L * 0.16, 0),
        pt(sx, sy, L * sweep, S * 0.5),
        pt(sx, sy, L * (sweep - 0.10), S * 0.48),
        pt(sx, sy, -L * 0.10, 0),
        pt(sx, sy, L * (sweep - 0.10), -S * 0.48),
        pt(sx, sy, L * sweep, -S * 0.5),
      ]);

      // Horizontal stabilizer
      g.fillStyle = "#cfd5dc";
      poly([
        pt(sx, sy, -L * 0.34, 0),
        pt(sx, sy, -L * 0.47, S * 0.18),
        pt(sx, sy, -L * 0.51, S * 0.16),
        pt(sx, sy, -L * 0.45, 0),
        pt(sx, sy, -L * 0.51, -S * 0.16),
        pt(sx, sy, -L * 0.47, -S * 0.18),
      ]);

      // Fuselage
      const fw = kind === "light" ? L * 0.08 : L * 0.065;
      g.fillStyle = airline === "SWA" ? "#304cb2" : airline === "UPS" ? "#5a3d2b" : "#f7f5f0";
      poly([
        pt(sx, sy, L * 0.52, 0, 1.5),
        pt(sx, sy, L * 0.36, fw, 1.5),
        pt(sx, sy, -L * 0.34, fw, 1.5),
        pt(sx, sy, -L * 0.50, 0, 1.8),
        pt(sx, sy, -L * 0.34, -fw, 1.5),
        pt(sx, sy, L * 0.36, -fw, 1.5),
      ]);

      // Vertical tail fin in airline color
      g.fillStyle = tailCol;
      poly([
        pt(sx, sy, -L * 0.30, 0, 2.2),
        pt(sx, sy, -L * 0.48, 0, 2.2),
        pt(sx, sy, -L * 0.52, 0, L * 0.18),
        pt(sx, sy, -L * 0.41, 0, L * 0.18),
      ]);
    }

    // Compact callsign tag at mid-to-close zoom
    if (v.k > 0.12 && (r.f || r.r)) {
      const label = r.f || r.r;
      g.font = "600 10px ui-monospace, SF Mono, Menlo, monospace";
      const tw = g.measureText(label).width;
      g.fillStyle = "rgba(20, 23, 29, 0.72)";
      g.fillRect(sx + 8, sy - 14, tw + 6, 13);
      g.fillStyle = "#f3eee4";
      g.fillText(label, sx + 11, sy - 4);
    }

    screenHits.push({ x: sx, y: sy, p });
  }

  function frame(now) {
    raf = enabled ? requestAnimationFrame(frame) : 0;
    if (host.isZooming()) return;
    layer.clear();
    screenHits = [];
    if (!enabled || !planes.size) return;

    const v = host.visibleImageBounds(100);
    const tNow = Date.now() + clockOffset;
    const list = [];
    for (const p of planes.values()) {
      const pos = currentPos(p, tNow);
      list.push({ p, pos });
    }
    list.sort((a, b) => a.pos.altM - b.pos.altM);
    for (const item of list) drawAircraft(item.p, item.pos, v, now);
  }

  poll();
  pollTimer = setInterval(poll, 6000);
  raf = requestAnimationFrame(frame);

  return {
    enable(v) {
      enabled = Boolean(v);
      layer.setVisible(enabled);
      if (enabled) {
        poll();
        if (!raf) raf = requestAnimationFrame(frame);
      } else {
        layer.clear();
      }
    },
    count: () => planes.size,
    isAvailable: () => apiAvailable,
    destroy() {
      clearInterval(pollTimer);
      cancelAnimationFrame(raf);
    },
  };
}
