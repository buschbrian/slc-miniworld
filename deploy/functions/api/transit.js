// Cloudflare Pages Function: /api/transit
// Decodes UTA GTFS-RT VehiclePositions protobuf into compact JSON filtered to Salt Lake Valley,
// dropping stale GPS fixes older than 5 minutes.

import { cachedJson } from "../../lib/edge-cache.js";
import { decodeFeedMessage } from "../../lib/gtfs-rt.js";

const UTA_VEHICLE_URL = "https://apps.rideuta.com/tms/gtfs/Vehicle";
const BBOX = { s: 40.40, n: 40.96, w: -112.26, e: -111.50 };
const MAX_STALE_SEC = 300;

export async function onRequestGet({ request, waitUntil }) {
  return cachedJson({
    request,
    waitUntil,
    cacheKeyPath: "/api/transit",
    ttlSec: 8,
    errorTtlSec: 10,
    async fetcher() {
      const up = await fetch(UTA_VEHICLE_URL, {
        headers: { "User-Agent": "slc-miniworld/1.0 (https://slc-miniworld.pages.dev)" },
      });
      if (!up.ok) throw new Error(`UTA Vehicle HTTP ${up.status}`);
      const feed = decodeFeedMessage(await up.arrayBuffer());
      const nowSec = Math.floor(Date.now() / 1000);
      const vehicles = [];
      for (const ent of feed.entities) {
        const v = ent.vehicle;
        if (!v?.pos || typeof v.pos.lat !== "number" || typeof v.pos.lon !== "number") continue;
        if (v.pos.lat < BBOX.s || v.pos.lat > BBOX.n || v.pos.lon < BBOX.w || v.pos.lon > BBOX.e) continue;
        const ts = v.timestamp || feed.timestamp || 0;
        if (ts > 0 && nowSec - ts > MAX_STALE_SEC) continue;
        vehicles.push({
          id: v.vehicle?.id || ent.id || "",
          lbl: v.vehicle?.label || v.vehicle?.id || ent.id || "",
          trip: v.trip?.tripId || "",
          route: v.trip?.routeId || "",
          lat: Math.round(v.pos.lat * 1e5) / 1e5,
          lon: Math.round(v.pos.lon * 1e5) / 1e5,
          brg: typeof v.pos.bearing === "number" ? Math.round(v.pos.bearing) : null,
          spd: Math.round((v.pos.speed || 0) * 10) / 10,
          ts,
        });
      }
      return {
        now: Date.now(),
        feedTs: feed.timestamp * 1000,
        src: "UTA GTFS-RT",
        vehicles,
      };
    },
  });
}
