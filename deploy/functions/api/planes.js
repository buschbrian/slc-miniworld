// Cloudflare Pages Function: /api/planes
// Relays live ADS-B aircraft around Salt Lake City International Airport (KSLC)
// from adsb.fi open data, edge-cached for 5 seconds.

const ADSB_URL = "https://opendata.adsb.fi/api/v2/lat/40.7884/lon/-111.9779/dist/25";
const MAX_ALT_FT = 22000; // ~17,700 ft above valley floor

export async function onRequestGet({ request }) {
  const cache = caches.default;
  const cacheKey = new Request(new URL("/api/planes", request.url).toString());
  const cached = await cache.match(cacheKey);
  if (cached) return cached;

  try {
    const up = await fetch(ADSB_URL, {
      headers: { "User-Agent": "slc-miniworld/1.0 (https://slc-miniworld.pages.dev)" },
    });
    if (!up.ok) {
      return new Response(JSON.stringify({ now: Date.now(), ac: [], error: up.status }), {
        status: 502,
        headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
      });
    }
    const raw = await up.json();
    const now = raw.now ? Math.round(raw.now * 1000) : Date.now();
    const ac = [];
    for (const a of raw.aircraft || []) {
      if (typeof a.lat !== "number" || typeof a.lon !== "number") continue;
      const alt = a.alt_baro === "ground" ? 4226 : (typeof a.alt_baro === "number" ? a.alt_baro : a.alt_geom);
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
        gnd: a.alt_baro === "ground" ? 1 : 0,
        gs: Math.round((a.gs || 0) * 10) / 10,
        trk: Math.round((a.track ?? a.calc_track ?? 0) * 10) / 10,
        vr: Math.round(a.baro_rate || a.geom_rate || 0),
        age: Math.round((a.seen_pos || a.seen || 0) * 10) / 10,
        desc: a.desc || "",
        op: a.ownOp || "",
      });
    }

    const res = new Response(JSON.stringify({ now, src: "adsb.fi", ac }), {
      headers: {
        "content-type": "application/json",
        "cache-control": "public, max-age=5, s-maxage=5",
        "access-control-allow-origin": "*",
      },
    });
    await cache.put(cacheKey, res.clone());
    return res;
  } catch (err) {
    return new Response(JSON.stringify({ now: Date.now(), ac: [], error: String(err) }), {
      status: 502,
      headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
    });
  }
}
