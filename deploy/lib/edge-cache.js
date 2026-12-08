// Shared Cloudflare Pages Function edge + per-isolate memory cache helper.
// Guards upstream public APIs (adsb.fi, UTA GTFS-RT, USGS) even on *.pages.dev where
// caches.default may bypass, and caches upstream errors briefly to prevent retry storms.

const memCache = new Map(); // key -> { body, status, contentType, expiresAt }

export async function cachedJson({ request, waitUntil, cacheKeyPath, ttlSec, errorTtlSec = 8, fetcher }) {
  const now = Date.now();
  const memHit = memCache.get(cacheKeyPath);
  if (memHit && now < memHit.expiresAt) {
    return new Response(memHit.body, {
      status: memHit.status,
      headers: {
        "content-type": memHit.contentType,
        "cache-control": `public, max-age=${ttlSec}, s-maxage=${ttlSec}`,
        "access-control-allow-origin": "*",
        "x-slc-cache": "HIT-MEM",
      },
    });
  }

  const cache = typeof caches !== "undefined" ? caches.default : null;
  const cacheUrl = new URL(cacheKeyPath, request.url).toString();
  const cacheReq = new Request(cacheUrl);

  if (cache) {
    try {
      const edgeHit = await cache.match(cacheReq);
      if (edgeHit) {
        const body = await edgeHit.text();
        memCache.set(cacheKeyPath, {
          body,
          status: edgeHit.status,
          contentType: "application/json",
          expiresAt: now + ttlSec * 1000,
        });
        return new Response(body, {
          status: edgeHit.status,
          headers: {
            "content-type": "application/json",
            "cache-control": `public, max-age=${ttlSec}, s-maxage=${ttlSec}`,
            "access-control-allow-origin": "*",
            "x-slc-cache": "HIT-EDGE",
          },
        });
      }
    } catch {}
  }

  let status = 200;
  let payload;
  let ttl = ttlSec;
  try {
    payload = await fetcher();
  } catch (err) {
    status = 502;
    ttl = errorTtlSec;
    payload = { now, error: String(err) };
  }

  const body = JSON.stringify(payload);
  memCache.set(cacheKeyPath, {
    body,
    status,
    contentType: "application/json",
    expiresAt: now + ttl * 1000,
  });

  const headers = {
    "content-type": "application/json",
    "cache-control": `public, max-age=${ttl}, s-maxage=${ttl}`,
    "access-control-allow-origin": "*",
    "x-slc-cache": status === 200 ? "MISS" : "MISS-ERR",
  };
  const res = new Response(body, { status, headers });

  if (cache) {
    const putPromise = cache.put(cacheReq, res.clone()).catch(() => {});
    if (typeof waitUntil === "function") waitUntil(putPromise);
    else await putPromise;
  }
  return res;
}
