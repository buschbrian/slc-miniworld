// Cloudflare Pages Function: /api/transit
// Decodes Utah Transit Authority (UTA) GTFS-RT VehiclePositions protobuf into compact JSON
// filtered to the Salt Lake Valley, edge-cached for 8 seconds.

import { decodeFeedMessage } from "../../lib/gtfs-rt.js";

const UTA_VEHICLE_URL = "https://apps.rideuta.com/tms/gtfs/Vehicle";
const BBOX = { s: 40.40, n: 40.96, w: -112.26, e: -111.50 };

export async function onRequestGet({ request }) {
  const cache = caches.default;
  const cacheKey = new Request(new URL("/api/transit", request.url).toString());
  const cached = await cache.match(cacheKey);
  if (cached) return cached;

  try {
    const up = await fetch(UTA_VEHICLE_URL, {
      headers: { "User-Agent": "slc-miniworld/1.0 (https://slc-miniworld.pages.dev)" },
    });
    if (!up.ok) {
      return new Response(JSON.stringify({ now: Date.now(), vehicles: [], error: up.status }), {
        status: 502,
        headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
      });
    }
    const feed = decodeFeedMessage(await up.arrayBuffer());
    const vehicles = [];
    for (const ent of feed.entities) {
      const v = ent.vehicle;
      if (!v?.pos || typeof v.pos.lat !== "number" || typeof v.pos.lon !== "number") continue;
      if (v.pos.lat < BBOX.s || v.pos.lat > BBOX.n || v.pos.lon < BBOX.w || v.pos.lon > BBOX.e) continue;
      vehicles.push({
        id: v.vehicle?.id || ent.id || "",
        lbl: v.vehicle?.label || v.vehicle?.id || ent.id || "",
        trip: v.trip?.tripId || "",
        route: v.trip?.routeId || "",
        lat: Math.round(v.pos.lat * 1e5) / 1e5,
        lon: Math.round(v.pos.lon * 1e5) / 1e5,
        brg: Math.round(v.pos.bearing || 0),
        spd: Math.round((v.pos.speed || 0) * 10) / 10,
        ts: v.timestamp || feed.timestamp || 0,
      });
    }

    const res = new Response(JSON.stringify({
      now: Date.now(),
      feedTs: feed.timestamp * 1000,
      src: "UTA GTFS-RT",
      vehicles,
    }), {
      headers: {
        "content-type": "application/json",
        "cache-control": "public, max-age=8, s-maxage=8",
        "access-control-allow-origin": "*",
      },
    });
    await cache.put(cacheKey, res.clone());
    return res;
  } catch (err) {
    return new Response(JSON.stringify({ now: Date.now(), vehicles: [], error: String(err) }), {
      status: 502,
      headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
    });
  }
}
