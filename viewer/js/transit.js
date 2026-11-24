// Live Utah Transit Authority (UTA) TRAX light rail, FrontRunner commuter rail,
// S-Line streetcar, and buses from /api/transit (GTFS-RT VehiclePositions) enriched
// with pre-baked static GTFS metadata (data/uta_transit.json).

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function hexRgb(hex, factor = 1) {
  const clean = (hex || "0076c0").replace("#", "");
  const n = parseInt(clean.length === 6 ? clean : "0076c0", 16);
  const r = Math.min(255, Math.round(((n >> 16) & 255) * factor));
  const g = Math.min(255, Math.round(((n >> 8) & 255) * factor));
  const b = Math.min(255, Math.round((n & 255) * factor));
  return `rgb(${r},${g},${b})`;
}

export function createTransit(host, geo, openCard, onCountChange) {
  const layer = host.createCanvasLayer("transit", 448, false);
  const g = layer.ctx;

  let staticData = null;
  const fleet = new Map(); // id -> { cur, prev, prevT, curT, meta }
  let screenHits = [];
  let enabled = true;
  let followId = null;
  let raf = 0;
  let pollTimer = 0;
  let liveRailActive = false;

  // Load optional pre-baked UTA static GTFS lookup (routes, shapes, trips, stations).
  const staticReady = fetch("data/uta_transit.json", { cache: "no-cache" })
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => { staticData = d; return d; })
    .catch(() => null);

  function resolveMeta(v) {
    let rid = v.route || "";
    let head = "";
    let shapeId = "";
    if (staticData && v.trip && staticData.trips?.[v.trip]) {
      const t = staticData.trips[v.trip];
      rid = rid || t[0];
      shapeId = t[1] || "";
      head = t[2] || "";
    }
    const rmeta = staticData?.routes?.[rid] || null;
    const short = rmeta ? rmeta[0] : (rid || "UTA");
    const longName = rmeta ? rmeta[1] : "";
    const rtype = rmeta ? rmeta[2] : (short === "750" ? 2 : /^70[134]|720$/.test(short) ? 0 : 3);
    const color = rmeta ? rmeta[3] : (short === "701" ? "00539f" : short === "703" ? "e31837" : short === "704" ? "00833e" : short === "750" ? "7d2248" : "0076c0");
    return { rid, short, longName, rtype, color, head, shapeId };
  }

  function modeLabel(rtype, short) {
    if (rtype === 2 || short === "750") return "FrontRunner";
    if (short === "720") return "S-Line";
    if (rtype === 0 || /^70[134]$/.test(short)) return "TRAX";
    return "UTA Bus";
  }

  async function poll() {
    if (!enabled || document.hidden) return;
    try {
      const res = await fetch("/api/transit", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = await res.json();
      const now = performance.now();
      const seen = new Set();
      let railCount = 0;

      for (const v of j.vehicles || []) {
        if (typeof v.lat !== "number" || typeof v.lon !== "number") continue;
        const id = v.id || v.trip;
        if (!id) continue;
        seen.add(id);
        const meta = resolveMeta(v);
        if (meta.rtype === 0 || meta.rtype === 2) railCount++;

        const existing = fleet.get(id);
        if (existing) {
          existing.prev = interpPos(existing, now);
          existing.prevT = now;
          existing.cur = v;
          existing.curT = now + 8500;
          existing.meta = meta;
          existing.seenAt = now;
        } else {
          fleet.set(id, {
            id,
            prev: { lat: v.lat, lon: v.lon, brg: v.brg || 0 },
            prevT: now,
            cur: v,
            curT: now,
            meta,
            seenAt: now,
          });
        }
      }
      for (const [id, item] of fleet) {
        if (!seen.has(id) && now - item.seenAt > 45e3) {
          fleet.delete(id);
          if (followId === id) followId = null;
        }
      }
      liveRailActive = railCount > 0;
      onCountChange?.(fleet.size, true);
    } catch {
      liveRailActive = false;
      onCountChange?.(fleet.size, false);
    }
  }

  function interpPos(item, now) {
    const dur = Math.max(1000, item.curT - item.prevT);
    const t = Math.max(0, Math.min(1, (now - item.prevT) / dur));
    const lat = item.prev.lat + (item.cur.lat - item.prev.lat) * t;
    const lon = item.prev.lon + (item.cur.lon - item.prev.lon) * t;
    const dLat = item.cur.lat - item.prev.lat;
    const dLon = item.cur.lon - item.prev.lon;
    let brg = item.cur.brg || item.prev.brg || 0;
    if (Math.hypot(dLat * 111132, dLon * 84000) > 4) {
      brg = (Math.atan2(dLon * Math.cos(lat * Math.PI / 180), dLat) * 180) / Math.PI;
    }
    return { lat, lon, brg };
  }

  function openVehicleCard(item) {
    const m = item.meta;
    const v = item.cur;
    const mph = Math.round((v.spd || 0) * 2.23694);
    const kind = modeLabel(m.rtype, m.short);
    const following = followId === item.id;
    openCard({
      kicker: kind,
      title: `<span class="badge" style="background:#${esc(m.color)};color:#fff">${esc(m.short)}</span>${esc(m.head || m.longName || kind)}`,
      body: `<p>Vehicle ${esc(v.lbl || item.id)}${mph > 0 ? ` · ${mph} mph` : " · Stopped"}</p>`
        + `<div class="actions"><button type="button" class="btn" id="btn-follow" aria-pressed="${following}">${following ? "Following" : "Follow vehicle"}</button></div>`
        + `<p class="meta">Live GPS via UTA GTFS-Realtime, refreshed every 8 seconds.</p>`,
      onMount(el) {
        const btn = el.querySelector("#btn-follow");
        if (btn) {
          btn.addEventListener("click", () => {
            followId = followId === item.id ? null : item.id;
            btn.setAttribute("aria-pressed", String(followId === item.id));
            btn.textContent = followId === item.id ? "Following" : "Follow vehicle";
          });
        }
      },
      onClose() {
        if (followId === item.id) followId = null;
      },
    });
  }

  host.onMapClick(20, ({ sx, sy }) => {
    if (!enabled) return false;
    let best = null;
    let bestD = 18;
    for (const hit of screenHits) {
      const d = Math.hypot(sx - hit.x, sy - hit.y);
      if (d < bestD) { bestD = d; best = hit.item; }
    }
    if (best) {
      openVehicleCard(best);
      return true;
    }
    return false;
  });

  function poly(pts) {
    g.beginPath();
    g.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
    g.closePath();
    g.fill();
  }

  function drawIsoBox(cx, cy, fe, fn, L, W, Hh, k, top, side, front) {
    const re = fn, rn = -fe;
    const corners = [[L / 2, W / 2], [L / 2, -W / 2], [-L / 2, -W / 2], [-L / 2, W / 2]].map(
      ([a, b]) => [fe * a + re * b, fn * a + rn * b],
    );
    const P = (e, n, u) => {
      const q = geo.enuToPx(e, n, u);
      return [cx + q[0] * k, cy + q[1] * k];
    };
    const base = corners.map(([e, n]) => P(e, n, 0));
    const roof = corners.map(([e, n]) => P(e, n, Hh));
    g.fillStyle = "rgba(18, 16, 14, 0.34)";
    poly(corners.map(([e, n]) => P(e + 0.6, n - 0.6, 0)));
    for (let i = 0; i < 4; i++) {
      const [e0, n0] = corners[i];
      const [e1, n1] = corners[(i + 1) % 4];
      const ne = n1 - n0, nn = -(e1 - e0);
      if (ne * geo.toward[0] + nn * geo.toward[1] <= 0) continue;
      g.fillStyle = i === 0 ? front : side;
      poly([base[i], base[(i + 1) % 4], roof[(i + 1) % 4], roof[i]]);
    }
    g.fillStyle = top;
    poly(roof);
  }

  function drawVehicle(item, pos, v) {
    const [ix, iy] = geo.latLonToPx(pos.lat, pos.lon, null);
    const sx = ix * v.k - v.ox;
    const sy = iy * v.k - v.oy;
    if (sx < -50 || sy < -50 || sx > v.w + 50 || sy > v.h + 50) return;

    const m = item.meta;
    const rad = (pos.brg || 0) * Math.PI / 180;
    const fe = Math.sin(rad);
    const fn = Math.cos(rad);
    const pxM = v.k * geo.ppm;

    if (pxM < 0.28) {
      // Far zoom: clean route-colored dot with crisp border
      g.fillStyle = `#${m.color}`;
      g.beginPath();
      g.arc(sx, sy, m.rtype === 0 || m.rtype === 2 ? 4.5 : 3.2, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = "#f7f4ec";
      g.lineWidth = 1.2;
      g.stroke();
    } else if (m.rtype === 2 || m.short === "750") {
      // FrontRunner: locomotive + 3 double-decker commuter coaches
      for (let c = -1; c <= 2; c++) {
        const off = geo.enuToPx(-fe * c * 26, -fn * c * 26, 0);
        const cx = sx + off[0] * v.k;
        const cy = sy + off[1] * v.k;
        const isLoco = c === -1;
        drawIsoBox(cx, cy, fe, fn, 24, 3.0, isLoco ? 4.4 : 4.8, v.k,
          isLoco ? "#7d2248" : "#e7e5e0",
          isLoco ? "#561530" : "#b9bec4",
          "#7d2248");
      }
    } else if (m.rtype === 0 || /^70[134]|720$/.test(m.short)) {
      // TRAX / S-Line: 3-car articulated light rail in line livery
      const cars = m.short === "720" ? 1 : 3;
      for (let c = 0; c < cars; c++) {
        const off = geo.enuToPx(-fe * (c - 1) * 26, -fn * (c - 1) * 26, 0);
        drawIsoBox(sx + off[0] * v.k, sy + off[1] * v.k, fe, fn, 24, 2.65, 3.6, v.k,
          "#e6e8ea", hexRgb(m.color, 0.85), `#${m.color}`);
      }
    } else {
      // UTA Bus
      drawIsoBox(sx, sy, fe, fn, 12.2, 2.55, 3.1, v.k,
        "#f2f4f7", hexRgb(m.color, 0.85), `#${m.color}`);
    }

    // Route badge at mid-to-close zoom
    if (pxM >= 0.45) {
      g.font = "700 9.5px system-ui, -apple-system, sans-serif";
      const label = m.short;
      const tw = g.measureText(label).width;
      const bx = sx - tw / 2 - 4;
      const by = sy - 18;
      g.fillStyle = `#${m.color}`;
      g.beginPath();
      g.roundRect(bx, by, tw + 8, 13, 3);
      g.fill();
      g.fillStyle = "#ffffff";
      g.fillText(label, bx + 4, by + 10);
    }

    screenHits.push({ x: sx, y: sy, item });
  }

  function frame(now) {
    raf = enabled ? requestAnimationFrame(frame) : 0;
    if (host.isZooming()) return;
    layer.clear();
    screenHits = [];
    if (!enabled || !fleet.size) return;

    const v = host.visibleImageBounds(60);
    const items = [];
    for (const item of fleet.values()) {
      const pos = interpPos(item, now);
      const [ix, iy] = geo.latLonToPx(pos.lat, pos.lon, null);
      items.push({ item, pos, iy });
      if (followId === item.id) {
        host.map.panTo(host.toLL(ix, iy, host.DZ), { animate: false });
      }
    }
    items.sort((a, b) => a.iy - b.iy);
    for (const entry of items) drawVehicle(entry.item, entry.pos, v);
  }

  staticReady.finally(() => {
    poll();
    pollTimer = setInterval(poll, 8500);
  });
  raf = requestAnimationFrame(frame);

  return {
    staticReady,
    getStatic: () => staticData,
    isLiveRailActive: () => enabled && liveRailActive,
    enable(v) {
      enabled = Boolean(v);
      layer.setVisible(enabled);
      if (enabled) {
        poll();
        if (!raf) raf = requestAnimationFrame(frame);
      } else {
        followId = null;
        layer.clear();
      }
    },
    destroy() {
      clearInterval(pollTimer);
      cancelAnimationFrame(raf);
    },
  };
}
