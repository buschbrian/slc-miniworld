// Cloudflare Pages Function: /api/board
// Decodes UTA GTFS-RT TripUpdates protobuf into compact arrival predictions, cached 15 s.
// Supports ?stops=a,b,c (filters by stop_id when present), ?trips=t1,t2, or returns the full
// active trip-update list (~350 active trips) so TV mode matches live trips reliably.

import { cachedJson } from "../../lib/edge-cache.js";
import { decodeFeedMessage } from "../../lib/gtfs-rt.js";

const UTA_TRIP_URL = "https://apps.rideuta.com/tms/gtfs/TripUpdate";

export async function onRequestGet({ request, waitUntil }) {
  const url = new URL(request.url);
  const stopsParam = (url.searchParams.get("stops") || url.searchParams.get("stop") || "").trim();
  const tripsParam = (url.searchParams.get("trips") || "").trim();

  const fullRes = await cachedJson({
    request,
    waitUntil,
    cacheKeyPath: "/api/board?_feed=1",
    ttlSec: 15,
    errorTtlSec: 10,
    async fetcher() {
      const up = await fetch(UTA_TRIP_URL, {
        headers: { "User-Agent": "slc-miniworld/1.0 (https://slc-miniworld.pages.dev)" },
      });
      if (!up.ok) throw new Error(`UTA TripUpdate HTTP ${up.status}`);
      const feed = decodeFeedMessage(await up.arrayBuffer());
      const updates = [];
      for (const ent of feed.entities) {
        const tu = ent.tripUpdate;
        if (!tu?.trip?.tripId || !tu.stopTimeUpdates.length) continue;
        updates.push({
          trip: tu.trip.tripId,
          route: tu.trip.routeId || "",
          stops: tu.stopTimeUpdates.map((s) => ({
            seq: s.stopSeq ?? null,
            id: s.stopId || "",
            arr: s.arrival?.time || s.departure?.time || 0,
            dep: s.departure?.time || s.arrival?.time || 0,
            dly: s.arrival?.delay ?? s.departure?.delay ?? 0,
          })),
        });
      }
      return { now: Date.now(), feedTs: feed.timestamp * 1000, updates };
    },
  });

  if (!fullRes.ok || (!stopsParam && !tripsParam)) return fullRes;

  const feedData = await fullRes.json();
  let updates = feedData.updates || [];
  if (stopsParam) {
    const wanted = new Set(stopsParam.split(",").filter(Boolean));
    // Keep updates matching stop_id directly; if UTA omits stop_id (sequence-only feed),
    // return all active updates so the client can match by (trip_id, stop_sequence).
    const hasStopIds = updates.some((u) => u.stops.some((s) => s.id));
    if (hasStopIds) {
      updates = updates
        .map((u) => ({ ...u, stops: u.stops.filter((s) => wanted.has(s.id)) }))
        .filter((u) => u.stops.length > 0);
    }
  } else if (tripsParam) {
    const wanted = new Set(tripsParam.split(",").filter(Boolean));
    updates = updates.filter((u) => wanted.has(u.trip));
  }

  return new Response(JSON.stringify({ now: Date.now(), feedTs: feedData.feedTs, updates }), {
    headers: {
      "content-type": "application/json",
      "cache-control": "public, max-age=10",
      "access-control-allow-origin": "*",
      "x-slc-cache": fullRes.headers.get("x-slc-cache") || "MISS",
    },
  });
}
