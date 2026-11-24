// Full-screen UTA station TV departures mode (?tv=<stop_id>).
// Centers the map on the chosen TRAX or FrontRunner station and polls /api/board
// every 15 seconds to display upcoming live arrivals.

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

export function initTvMode(host, geo, transit) {
  const qs = new URLSearchParams(location.search);
  const stopId = qs.get("tv");
  if (!stopId) return false;

  document.body.classList.add("tv-mode");
  const board = document.createElement("aside");
  board.className = "slc-tv-board";
  board.innerHTML = `<h1 id="tv-name">Loading station…</h1>
    <div class="tv-sub" id="tv-clock">—</div>
    <div class="slc-tv-rows" id="tv-rows"><p class="slc-note">Connecting to UTA live departures…</p></div>
    <div class="slc-tv-foot"><span>Live UTA GTFS-RT</span><a href="./">Exit TV mode</a></div>`;
  document.body.appendChild(board);

  const nameEl = board.querySelector("#tv-name");
  const clockEl = board.querySelector("#tv-clock");
  const rowsEl = board.querySelector("#tv-rows");

  const tickClock = () => {
    clockEl.textContent = new Date().toLocaleTimeString("en-US", {
      hour: "numeric", minute: "2-digit", second: "2-digit", timeZone: "America/Denver",
    }) + " MT";
  };
  tickClock();
  setInterval(tickClock, 1000);

  let station = null;
  let stationStopIds = new Set([stopId]);
  let matchingTrips = new Map(); // trip_id -> seq

  transit.staticReady.then((data) => {
    if (!data?.stations) {
      nameEl.textContent = `UTA Stop ${stopId}`;
      return;
    }
    station = data.stations.find((s) => s.id === stopId || (s.ids || []).includes(stopId));
    if (station) {
      nameEl.textContent = station.name;
      stationStopIds = new Set(station.ids || [station.id]);
      const across = Number(qs.get("m")) || 320;
      host.flyToLatLon(station.lat, station.lon, across, false);

      // Build trip -> sequence lookup for this station's platforms
      for (const [tid, pairs] of Object.entries(data.tripStops || {})) {
        for (const [seq, sid] of pairs) {
          if (stationStopIds.has(sid)) matchingTrips.set(tid, seq);
        }
      }
    } else {
      nameEl.textContent = `UTA Stop ${stopId}`;
    }
    refreshBoard();
  });

  async function refreshBoard() {
    try {
      const data = transit.getStatic();
      const tripsArg = matchingTrips.size ? `?trips=${encodeURIComponent([...matchingTrips.keys()].slice(0, 120).join(","))}` : `?stop=${encodeURIComponent(stopId)}`;
      const res = await fetch(`/api/board${tripsArg}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = await res.json();
      const nowSec = Math.floor(Date.now() / 1000);
      const upcoming = [];

      for (const u of j.updates || []) {
        const wantSeq = matchingTrips.get(u.trip);
        for (const st of u.stops || []) {
          const match = stationStopIds.has(st.id) || (wantSeq != null && st.seq === wantSeq);
          if (!match) continue;
          const eta = st.arr || st.dep || 0;
          const mins = Math.round((eta - nowSec) / 60);
          if (mins < -1 || mins > 90) continue;
          const tInfo = data?.trips?.[u.trip];
          const rid = u.route || tInfo?.[0] || "";
          const rInfo = data?.routes?.[rid];
          upcoming.push({
            mins: Math.max(0, mins),
            short: rInfo?.[0] || rid || "UTA",
            color: rInfo?.[3] || "00539f",
            head: tInfo?.[2] || rInfo?.[1] || "Scheduled trip",
          });
        }
      }

      upcoming.sort((a, b) => a.mins - b.mins);
      if (!upcoming.length) {
        rowsEl.innerHTML = `<p class="slc-note">No departures reported in the next 90 minutes.</p>`;
        return;
      }
      rowsEl.innerHTML = upcoming.slice(0, 12).map((u) => (
        `<div class="slc-tv-row">`
        + `<span class="tv-rt" style="background:#${esc(u.color)};color:#fff">${esc(u.short)}</span>`
        + `<span class="tv-dest">${esc(u.head)}</span>`
        + `<span class="tv-min">${u.mins === 0 ? "DUE" : `${u.mins}m`}</span>`
        + `</div>`
      )).join("");
    } catch {
      rowsEl.innerHTML = `<p class="slc-note">Live departures unavailable right now (retrying…).</p>`;
    }
  }

  setInterval(refreshBoard, 15000);
  // Keep screen awake if supported
  try { navigator.wakeLock?.request("screen").catch(() => {}); } catch {}
  return true;
}
