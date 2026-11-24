// Cloudflare Pages Function: /api/board?trips=id1,id2...
// Decodes UTA GTFS-RT TripUpdates protobuf into compact per-trip arrival predictions,
// edge-cached for 15 seconds. Used by station cards and full-screen TV departures mode.

import { decodeFeedMessage } from "../../lib/gtfs-rt.js";

const UTA_TRIP_URL = "https://apps.rideuta.com/tms/gtfs/TripUpdate";

export async function onRequestGet({ request }) {
  const url = new URL(request.url);
  const stopParam = (url.searchParams.get("stop") || "").trim();
  const tripsParam = (url.searchParams.get("trips") || "").trim();

  const cache = caches.default;
  const cacheKey = new Request(new URL("/api/board?_feed=1", request.url).toString());
  let feedData = null;

  const cached = await cache.match(cacheKey);
  if (cached) {
    feedData = await cached.json();
  } else {
    try {
      const up = await fetch(UTA_TRIP_URL, {
        headers: { "User-Agent": "slc-miniworld/1.0 (https://slc-miniworld.pages.dev)" },
      });
      if (!up.ok) {
        return new Response(JSON.stringify({ now: Date.now(), updates: [], error: up.status }), {
          status: 502,
          headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
        });
      }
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
      feedData = { now: Date.now(), feedTs: feed.timestamp * 1000, updates };
      const cacheRes = new Response(JSON.stringify(feedData), {
        headers: {
          "content-type": "application/json",
          "cache-control": "public, max-age=15, s-maxage=15",
        },
      });
      await cache.put(cacheKey, cacheRes);
    } catch (err) {
      return new Response(JSON.stringify({ now: Date.now(), updates: [], error: String(err) }), {
        status: 502,
        headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
      });
    }
  }

  let updates = feedData.updates;
  if (stopParam) {
    updates = updates
      .map((u) => ({ ...u, stops: u.stops.filter((s) => s.id === stopParam) }))
      .filter((u) => u.stops.length > 0);
  } else if (tripsParam) {
    const wanted = new Set(tripsParam.split(",").filter(Boolean));
    updates = updates.filter((u) => wanted.has(u.trip));
  }

  return new Response(JSON.stringify({ now: Date.now(), feedTs: feedData.feedTs, updates }), {
    headers: {
      "content-type": "application/json",
      "cache-control": "public, max-age=10",
      "access-control-allow-origin": "*",
    },
  });
}
