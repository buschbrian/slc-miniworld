// Exact JS port of pipeline/geo.py for Tiny Salt Lake City's frozen orthographic camera.
// Shares one projection across every viewer layer, plus optional public-domain binary
// elevation/depth grids (ground.bin / depth.bin) and Salt Lake grid-address lookup.

const A_WGS84 = 6378137.0;
const F_WGS84 = 1 / 298.257223563;
const E2 = F_WGS84 * (2 - F_WGS84);
const DEG = Math.PI / 180;

export const DEFAULT_CAMERA = {
  anchor: { name: "Salt Lake Temple", lat: 40.770455, lon: -111.891907 },
  h0: 1297.4,
  geoid_offset_m: -16.6,
  heading_deg: 45.0,
  elevation_deg: 30.0,
  ppm: 3.4,
  overview_ppm: 0.425,
  zoom: 8,
  step_px: 768,
  frame_px: 1024,
};

// Salt Lake street-grid origin (Main Street & South Temple) relative to the camera anchor.
const ORIGIN_E = -78.5;
const ORIGIN_N = 143.8;
const UNIT_E = 2.43;
const UNIT_N = 2.33;

export function ecef(lat, lon, h) {
  const la = lat * DEG;
  const lo = lon * DEG;
  const sinLa = Math.sin(la);
  const cosLa = Math.cos(la);
  const n = A_WGS84 / Math.sqrt(1 - E2 * sinLa * sinLa);
  return [
    (n + h) * cosLa * Math.cos(lo),
    (n + h) * cosLa * Math.sin(lo),
    (n * (1 - E2) + h) * sinLa,
  ];
}

export function createGeo(camOverrides = null, grids = null) {
  const cam = {
    ...DEFAULT_CAMERA,
    ...(camOverrides || {}),
    anchor: { ...DEFAULT_CAMERA.anchor, ...(camOverrides?.anchor || {}) },
  };
  const lat0 = cam.anchor.lat * DEG;
  const lon0 = cam.anchor.lon * DEG;
  const h0 = cam.h0;
  const ppm = cam.ppm;
  const ecef0 = ecef(cam.anchor.lat, cam.anchor.lon, h0);

  const sinLat0 = Math.sin(lat0);
  const cosLat0 = Math.cos(lat0);
  const sinLon0 = Math.sin(lon0);
  const cosLon0 = Math.cos(lon0);

  const hRad = cam.heading_deg * DEG;
  const eRad = cam.elevation_deg * DEG;
  const right = [Math.cos(hRad), -Math.sin(hRad), 0];
  const up = [Math.sin(eRad) * Math.sin(hRad), Math.sin(eRad) * Math.cos(hRad), Math.cos(eRad)];
  const fwd = [Math.cos(eRad) * Math.sin(hRad), Math.cos(eRad) * Math.cos(hRad), -Math.sin(eRad)];
  const toward = [-Math.sin(hRad), -Math.cos(hRad)];

  // 2x2 ground-plane screen matrix: ground (e, n) -> (X, Y) / ppm
  const m00 = right[0], m01 = right[1];
  const m10 = -up[0], m11 = -up[1];
  const det = m00 * m11 - m01 * m10;

  function enu(lat, lon, hAbs = h0) {
    const p = ecef(lat, lon, hAbs);
    const dx = p[0] - ecef0[0];
    const dy = p[1] - ecef0[1];
    const dz = p[2] - ecef0[2];
    return [
      -sinLon0 * dx + cosLon0 * dy,
      -sinLat0 * cosLon0 * dx - sinLat0 * sinLon0 * dy + cosLat0 * dz,
      cosLat0 * cosLon0 * dx + cosLat0 * sinLon0 * dy + sinLat0 * dz,
    ];
  }

  function enuToPx(e, n, u = 0) {
    const x = (right[0] * e + right[1] * n) * ppm;
    const y = -(up[0] * e + up[1] * n + up[2] * u) * ppm;
    const depth = fwd[0] * e + fwd[1] * n + fwd[2] * u;
    return [x, y, depth];
  }

  function sampleGrid(meta, arr, e, n, smooth) {
    if (!meta || !arr) return null;
    const fx = (e - meta.e0) / meta.res - 0.5;
    const fn = (n - meta.n0) / meta.res - 0.5;
    const i = Math.floor(fx);
    const j = Math.floor(fn);
    if (i < 0 || j < 0 || i >= meta.w - 1 || j >= meta.h - 1) return null;
    if (!smooth) {
      return arr[Math.round(fn) * meta.w + Math.round(fx)] / meta.scale - meta.offset;
    }
    const tx = fx - i;
    const ty = fn - j;
    const a = arr[j * meta.w + i];
    const b = arr[j * meta.w + i + 1];
    const c = arr[(j + 1) * meta.w + i];
    const d = arr[(j + 1) * meta.w + i + 1];
    return ((a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty) / meta.scale - meta.offset;
  }

  // Ground height relative to anchor h0 (metres). Returns 0 when no ground grid is loaded.
  function groundRel(e, n) {
    if (!grids?.ground) return 0;
    const v = sampleGrid(grids.meta.ground, grids.ground, e, n, true);
    return v == null ? 0 : v;
  }

  function topRel(e, n) {
    if (!grids?.top) return null;
    return sampleGrid(grids.meta.ground, grids.top, e, n, false);
  }

  // (lat, lon) -> detail image pixel [X, Y, depth]. hRel is metres above anchor h0
  // (pass null to sample ground.bin when loaded, or 0 on anchor plane).
  function latLonToPx(lat, lon, hRel = null) {
    const p0 = enu(lat, lon, h0);
    const lift = hRel == null ? groundRel(p0[0], p0[1]) : hRel;
    if (lift === 0) return enuToPx(p0[0], p0[1], p0[2]);
    const p = enu(lat, lon, h0 + lift);
    return enuToPx(p[0], p[1], p[2]);
  }

  // (lat, lon) at an orthometric/MSL altitude in metres (e.g. aircraft barometric altitude).
  function latLonMslToPx(lat, lon, altMslM) {
    const hEllip = altMslM + cam.geoid_offset_m;
    const p = enu(lat, lon, hEllip);
    return enuToPx(p[0], p[1], p[2]);
  }

  // Detail pixel (X, Y) -> ground ENU (e, n) on the anchor plane (u = 0).
  function pxToGroundEnu(x, y) {
    return [
      (m11 * x - m01 * y) / det / ppm,
      (-m10 * x + m00 * y) / det / ppm,
    ];
  }

  // Detail pixel direction (dx, dy) -> ground ENU vector (de, dn).
  function dirPxToGround(dx, dy) {
    return [
      (m11 * dx - m01 * dy) / det / ppm,
      (-m10 * dx + m00 * dy) / det / ppm,
    ];
  }

  // Detail pixel (X, Y) -> approximate (lat, lon) via Newton refinement on the ground plane.
  function pxToLatLon(x, y, hRel = 0) {
    const [e, n] = pxToGroundEnu(x, y);
    let lat = cam.anchor.lat + n / 111132.0;
    let lon = cam.anchor.lon + e / (111320.0 * Math.cos(lat0));
    const eps = 1e-4;
    for (let k = 0; k < 5; k++) {
      const p = latLonToPx(lat, lon, hRel);
      const pa = latLonToPx(lat + eps, lon, hRel);
      const po = latLonToPx(lat, lon + eps, hRel);
      const j11 = (pa[0] - p[0]) / eps;
      const j21 = (pa[1] - p[1]) / eps;
      const j12 = (po[0] - p[0]) / eps;
      const j22 = (po[1] - p[1]) / eps;
      const d = j11 * j22 - j12 * j21;
      if (Math.abs(d) < 1e-9) break;
      const rx = x - p[0];
      const ry = y - p[1];
      lat += (j22 * rx - j12 * ry) / d;
      lon += (j11 * ry - j21 * rx) / d;
      if (Math.hypot(rx, ry) < 0.05) break;
    }
    return { lat, lon };
  }

  // Compass bearing of true North on screen in degrees clockwise from screen-up.
  function northAngleDeg() {
    const a = latLonToPx(cam.anchor.lat, cam.anchor.lon, 0);
    const b = latLonToPx(cam.anchor.lat + 0.01, cam.anchor.lon, 0);
    return (Math.atan2(b[0] - a[0], -(b[1] - a[1])) * 180) / Math.PI;
  }

  // Salt Lake City street-grid address near detail pixel (x, y).
  function gridAddress(x, y) {
    const [e, n] = pxToGroundEnu(x, y);
    const fmt = (v, pos, neg, zero) => {
      const r = Math.round(v / 50) * 50;
      return Math.abs(v) < 50 ? zero : `${Math.abs(r)} ${r > 0 ? pos : neg}`;
    };
    return {
      ns: fmt((n + ORIGIN_N) / UNIT_N, "N", "S", "S Temple"),
      ew: fmt((e + ORIGIN_E) / UNIT_E, "E", "W", "Main"),
    };
  }

  // Optional depth occlusion test when depth.bin is loaded.
  function depthVisible(ix, iy, depthM, tolM = 4.0) {
    if (!grids?.depth || !grids?.meta?.depth) return 1;
    const dg = grids.meta.depth;
    const gx = Math.round((ix - dg.x0) / dg.scale);
    const gy = Math.round((iy - dg.y0) / dg.scale);
    if (gx < 0 || gy < 0 || gx >= dg.w || gy >= dg.h) return 1;
    const surf = dg.lo + grids.depth[gy * dg.w + gx] * (dg.span / 65535);
    return surf > depthM - tolM ? 1 : 0;
  }

  return {
    cam,
    right,
    up,
    fwd,
    toward,
    ppm,
    enu,
    enuToPx,
    groundRel,
    topRel,
    latLonToPx,
    latLonMslToPx,
    pxToGroundEnu,
    dirPxToGround,
    pxToLatLon,
    northAngleDeg,
    gridAddress,
    depthVisible,
    hasGrids: Boolean(grids?.ground || grids?.depth),
  };
}

// Optional loader for gzipped row-delta Uint16 elevation/depth grids (Phase 3 public-domain 3DEP/UGRC LiDAR).
async function fetchDeltaGrid(url, width, expectedCells) {
  const res = await fetch(url, { priority: "low" });
  if (!res.ok) return null;
  const raw = await new Response(res.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  if (raw.byteLength !== expectedCells * 2) return null;
  const delta = new Int16Array(raw);
  const out = new Uint16Array(delta.length);
  for (let i = 0; i < delta.length; i += width) {
    let v = 0;
    for (let x = 0; x < width; x++) {
      v = (v + delta[i + x]) & 0xffff;
      out[i + x] = v;
    }
  }
  return out;
}

export async function loadOptionalGrids(baseUrl = "data/") {
  try {
    const metaRes = await fetch(baseUrl + "elevation.json", { cache: "no-cache" });
    if (!metaRes.ok) return null;
    const meta = await metaRes.json();
    const g = meta.ground;
    const d = meta.depth;
    const [gd, dd] = await Promise.all([
      g ? fetchDeltaGrid(baseUrl + g.file, g.w, g.w * g.h * (g.bands || 2)) : null,
      d ? fetchDeltaGrid(baseUrl + d.file, d.w, d.w * d.h) : null,
    ]);
    const n2 = g ? g.w * g.h : 0;
    return {
      meta,
      ground: gd ? gd.subarray(0, n2) : null,
      top: gd && (g.bands || 2) >= 2 ? gd.subarray(n2) : null,
      depth: dd,
    };
  } catch {
    return null;
  }
}
