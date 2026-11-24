// Warm streetlight pools along Salt Lake City streets and landmark highlights after dusk.
// Samples lamp positions from life.json paths (skipping occluded spans) and composites
// additive warm halos onto a lightweight soft-DPR canvas whenever solar altitude drops.

const LANDMARK_GLOWS = [
  { name: "Temple Square", lat: 40.770364, lon: -111.892534, r: 42, alpha: 0.72, color: "255,214,138" },
  { name: "Utah State Capitol", lat: 40.777396, lon: -111.888217, r: 46, alpha: 0.68, color: "255,222,162" },
  { name: "Delta Center", lat: 40.768327, lon: -111.901055, r: 48, alpha: 0.58, color: "220,206,255" },
  { name: "City and County Building", lat: 40.759534, lon: -111.886797, r: 34, alpha: 0.55, color: "255,204,126" },
  { name: "Rice-Eccles Stadium", lat: 40.759816, lon: -111.848913, r: 54, alpha: 0.52, color: "255,218,170" },
];

export function createLights(host, geo, atmo, cfg) {
  const layer = host.createCanvasLayer("lights", 425, true);
  let lamps = [];
  let enabled = true;
  let lastKey = "";

  // Pre-render soft radial streetlight glow sprite once.
  const sprite = document.createElement("canvas");
  sprite.width = sprite.height = 64;
  {
    const s = sprite.getContext("2d");
    const gr = s.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, "rgba(255, 200, 118, 0.92)");
    gr.addColorStop(0.28, "rgba(255, 174, 86, 0.42)");
    gr.addColorStop(1, "rgba(255, 148, 56, 0)");
    s.fillStyle = gr;
    s.fillRect(0, 0, 64, 64);
  }

  // Resolve landmark glow pixels from config places when available (already terrain-lifted).
  const placeMap = new Map((cfg.places || []).map((p) => [p.name, p.px]));
  const landmarks = LANDMARK_GLOWS.map((l) => {
    const px = placeMap.get(l.name);
    if (px) {
      const s = 2 ** (host.DZ - px[2]);
      return { ...l, x: px[0] * s, y: px[1] * s };
    }
    const [x, y] = geo.latLonToPx(l.lat, l.lon, 0);
    return { ...l, x, y };
  });

  function setRoadsFromLife(lifeData) {
    lamps = [];
    if (!lifeData?.ways) return;
    const kinds = lifeData.kinds || [];
    const skip = new Set([kinds.indexOf("foot"), kinds.indexOf("service"), kinds.indexOf("rail")]);
    const stepPx = 38 * (lifeData.ppm || geo.ppm);

    for (let wi = 0; wi < lifeData.ways.length; wi++) {
      const w = lifeData.ways[wi];
      if (skip.has(w[0])) continue;
      const flat = w[4];
      const hidden = w[5] || [];
      const n = flat.length / 2;
      if (n < 2) continue;

      let x = flat[0], y = flat[1];
      let s = 0;
      let nextLamp = 18 + (wi % 3) * 14;
      const isMotorway = w[0] === 0 ? 1 : 0;

      for (let i = 1; i < n; i++) {
        const nx = x + flat[2 * i];
        const ny = y + flat[2 * i + 1];
        const seg = Math.hypot(nx - x, ny - y);
        while (nextLamp <= s + seg && seg > 0.01) {
          const dist = nextLamp;
          let isHid = false;
          for (let h = 0; h < hidden.length; h += 2) {
            if (dist >= hidden[h] && dist <= hidden[h + 1]) { isHid = true; break; }
          }
          if (!isHid) {
            const t = (dist - s) / seg;
            lamps.push(x + (nx - x) * t, y + (ny - y) * t, isMotorway);
          }
          nextLamp += stepPx;
        }
        s += seg;
        x = nx;
        y = ny;
      }
    }
    lastKey = "";
  }

  function frame() {
    requestAnimationFrame(frame);
    const night = enabled && atmo.state.enabled ? atmo.state.nightFactor : 0;
    const v = host.visibleImageBounds(48);
    const key = night > 0.01
      ? `${v.ox.toFixed(1)},${v.oy.toFixed(1)},${v.k.toFixed(4)},${v.w},${v.h},${night.toFixed(2)},${lamps.length}`
      : "off";
    if (key === lastKey) return;
    lastKey = key;

    layer.clear();
    if (night <= 0.01 || host.isZooming()) return;

    const pxM = host.pxPerM();
    if (pxM < 0.08) return;

    const ctx = layer.ctx;
    ctx.globalCompositeOperation = "lighter";

    // Streetlight pools
    const r = Math.max(2.2, 6.8 * pxM);
    const pad = r * 1.4;
    ctx.globalAlpha = night * Math.min(0.68, 0.28 + pxM * 0.16);
    for (let i = 0; i < lamps.length; i += 3) {
      const sx = lamps[i] * v.k - v.ox;
      const sy = lamps[i + 1] * v.k - v.oy;
      if (sx < -pad || sy < -pad || sx > v.w + pad || sy > v.h + pad) continue;
      const rr = lamps[i + 2] ? r * 1.3 : r;
      ctx.drawImage(sprite, sx - rr, sy - rr * 0.62, rr * 2, rr * 1.24);
    }

    // Landmark accent pools
    for (const lm of landmarks) {
      const sx = lm.x * v.k - v.ox;
      const sy = lm.y * v.k - v.oy;
      const rr = Math.max(12, lm.r * pxM);
      if (sx + rr < 0 || sy + rr < 0 || sx - rr > v.w || sy - rr > v.h) continue;
      ctx.globalAlpha = night * lm.alpha * 0.6;
      const gr = ctx.createRadialGradient(sx, sy, 0, sx, sy, rr);
      gr.addColorStop(0, `rgba(${lm.color}, 0.85)`);
      gr.addColorStop(0.45, `rgba(${lm.color}, 0.28)`);
      gr.addColorStop(1, `rgba(${lm.color}, 0)`);
      ctx.fillStyle = gr;
      ctx.beginPath();
      ctx.ellipse(sx, sy, rr, rr * 0.65, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
  }

  requestAnimationFrame(frame);

  return {
    setRoadsFromLife,
    enable(v) {
      enabled = Boolean(v);
      lastKey = "";
      if (!enabled) layer.clear();
    },
  };
}
