// Desktop corner overview minimap: shows valley/detail footprint, painted bounds,
// and live viewport rectangle. Click or drag inside the minimap to pan the main map.

export function createMinimap(host, el) {
  if (!el) return null;
  const over = host.layers[host.overKey] || host.mainLayer;
  const det = host.layers[host.detailKey] || null;
  if (!over) { el.hidden = true; return null; }

  const canvas = document.createElement("canvas");
  el.appendChild(canvas);
  const ctx = canvas.getContext("2d");

  // Convert overview bounds into detail-zoom pixel coordinates so everything shares one frame.
  const ovScale = 2 ** (host.DZ - over.native_zoom);
  const b0 = [
    over.bounds_px[0] * ovScale,
    over.bounds_px[1] * ovScale,
    over.bounds_px[2] * ovScale,
    over.bounds_px[3] * ovScale,
  ];
  const worldW = b0[2] - b0[0];
  const worldH = b0[3] - b0[1];

  const detBox = det ? det.bounds_px : null;

  function toMini(ix, iy, w, h) {
    const pad = 8;
    const sx = (w - pad * 2) / worldW;
    const sy = (h - pad * 2) / worldH;
    const s = Math.min(sx, sy);
    const ox = (w - worldW * s) / 2;
    const oy = (h - worldH * s) / 2;
    return [ox + (ix - b0[0]) * s, oy + (iy - b0[1]) * s, s, ox, oy];
  }

  function fromMini(mx, my) {
    const r = el.getBoundingClientRect();
    const [, , s, ox, oy] = toMini(0, 0, r.width, r.height);
    return [(mx - ox) / s + b0[0], (my - oy) / s + b0[1]];
  }

  function draw() {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(r.width * dpr) || canvas.height !== Math.round(r.height * dpr)) {
      canvas.width = Math.round(r.width * dpr);
      canvas.height = Math.round(r.height * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, r.width, r.height);

    // Overview valley footprint
    const [ox0, oy0] = toMini(b0[0], b0[1], r.width, r.height);
    const [ox1, oy1] = toMini(b0[2], b0[3], r.width, r.height);
    ctx.fillStyle = "rgba(140, 150, 165, 0.14)";
    ctx.strokeStyle = "rgba(140, 150, 165, 0.35)";
    ctx.lineWidth = 1;
    ctx.fillRect(ox0, oy0, ox1 - ox0, oy1 - oy0);
    ctx.strokeRect(ox0, oy0, ox1 - ox0, oy1 - oy0);

    // Painted detail bounds
    if (detBox) {
      const [dx0, dy0] = toMini(detBox[0], detBox[1], r.width, r.height);
      const [dx1, dy1] = toMini(detBox[2], detBox[3], r.width, r.height);
      ctx.fillStyle = "rgba(230, 157, 82, 0.24)";
      ctx.strokeStyle = "rgba(230, 157, 82, 0.72)";
      ctx.lineWidth = 1.2;
      ctx.fillRect(dx0, dy0, dx1 - dx0, dy1 - dy0);
      ctx.strokeRect(dx0, dy0, dx1 - dx0, dy1 - dy0);
    }

    // Current viewport rectangle
    const v = host.visibleImageBounds(0);
    const [vx0, vy0] = toMini(v.x0, v.y0, r.width, r.height);
    const [vx1, vy1] = toMini(v.x1, v.y1, r.width, r.height);
    const rw = Math.max(6, vx1 - vx0);
    const rh = Math.max(6, vy1 - vy0);
    ctx.fillStyle = "rgba(238, 99, 78, 0.16)";
    ctx.strokeStyle = "#ee634e";
    ctx.lineWidth = 1.6;
    ctx.fillRect(vx0, vy0, rw, rh);
    ctx.strokeRect(vx0, vy0, rw, rh);
  }

  let dragging = false;
  function panToEvent(e) {
    const r = el.getBoundingClientRect();
    const [ix, iy] = fromMini(e.clientX - r.left, e.clientY - r.top);
    host.map.panTo(host.toLL(ix, iy, host.DZ), { animate: false });
  }

  el.addEventListener("pointerdown", (e) => {
    dragging = true;
    el.setPointerCapture(e.pointerId);
    panToEvent(e);
  });
  el.addEventListener("pointermove", (e) => {
    if (dragging) panToEvent(e);
  });
  el.addEventListener("pointerup", () => { dragging = false; });
  el.addEventListener("pointercancel", () => { dragging = false; });

  host.on("move", draw);
  host.on("zoomend", draw);
  host.on("resize", draw);
  draw();

  return { draw };
}
