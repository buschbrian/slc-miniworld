// Cloudflare Pages Function: /api/planes
// Relays live ADS-B aircraft around KSLC from adsb.fi, preferring geometric (ellipsoidal)
// altitude alt_geom when reported so winter pressure swings don't skew 3D height.

import { cachedJson } from "../../lib/edge-cache.js";

const ADSB_URL = "https://opendata.adsb.fi/api/v2/lat/40.7884/lon/-111.9779/dist/25";
const MAX_ALT_FT = 22000;
const KSLC_GROUND_FT = 4226;

export async function onRequestGet({ request, waitUntil }) {
  return cachedJson({
    request,
    waitUntil,
    cacheKeyPath: "/api/planes",
    ttlSec: 5,
    errorTtlSec: 8,
    async fetcher() {
      const up = await fetch(ADSB_URL, {
        headers: { "User-Agent": "slc-miniworld/1.0 (https://slc-miniworld.pages.dev)" },
      });
      if (!up.ok) throw new Error(`adsb.fi HTTP ${up.status}`);
      const raw = await up.json();
      const now = raw.now ? Math.round(raw.now * 1000) : Date.now();
      const ac = [];
      for (const a of raw.aircraft || []) {
        if (typeof a.lat !== "number" || typeof a.lon !== "number") continue;
        const gnd = a.alt_baro === "ground" ? 1 : 0;
        const hasGeom = typeof a.alt_geom === "number";
        const alt = gnd ? KSLC_GROUND_FT : (hasGeom ? a.alt_geom : a.alt_baro);
        if (typeof alt !== "number" || alt > MAX_ALT_FT) continue;
        ac.push({
          h: a.hex,
          f: (a.flight || "").trim(),
          r: a.r || "",
          t: a.t || "",
          c: a.category || "",
          lat: a.lat,
          lon: a.lon,
          alt: Math.round(alt),
          geom: !gnd && hasGeom ? 1 : 0,
          gnd,
          gs: Math.round((a.gs || 0) * 10) / 10,
          trk: Math.round((a.track ?? a.calc_track ?? 0) * 10) / 10,
          vr: Math.round(a.geom_rate || a.baro_rate || 0),
          age: Math.round((a.seen_pos || a.seen || 0) * 10) / 10,
          desc: a.desc || "",
          op: a.ownOp || "",
        });
      }
      return { now, src: "adsb.fi", ac };
    },
  });
}
