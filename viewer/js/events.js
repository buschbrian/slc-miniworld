// Live sports & venue badges for Salt Lake Valley from ESPN's public scoreboards (zero key):
// Delta Center (Utah Jazz NBA, Utah Mammoth NHL), Rice-Eccles Stadium (Utah Utes),
// and America First Field (Real Salt Lake MLS).
// Preview with ?event=delta, ?event=rice, or ?event=aff (append :post for Final).

const VENUES = {
  delta: {
    name: "Delta Center",
    placeName: "Delta Center",
    lat: 40.768327,
    lon: -111.901055,
    hRel: -8,
    match: /delta center/i,
    leagues: [
      ["basketball", "nba"],
      ["hockey", "nhl"],
    ],
  },
  rice: {
    name: "Rice-Eccles Stadium",
    placeName: "Rice-Eccles Stadium",
    lat: 40.759816,
    lon: -111.848913,
    hRel: 105,
    match: /rice-eccles/i,
    leagues: [["football", "college-football"]],
  },
  aff: {
    name: "America First Field",
    placeName: null,
    lat: 40.5829,
    lon: -111.8934,
    hRel: 54,
    match: /america first field|rio tinto/i,
    leagues: [["soccer", "usa.1"]],
  },
};

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

export function createEvents(host, geo, cfg, openCard, onCountChange) {
  const q = new URLSearchParams(location.search).get("event");
  const placeMap = new Map((cfg.places || []).map((p) => [p.name, p.px]));
  const markers = new Map();
  const state = {};
  let enabled = true;

  function venueLL(V) {
    const px = V.placeName && placeMap.get(V.placeName);
    if (px) return host.toLL(px[0], px[1], px[2]);
    const [ix, iy] = geo.latLonToPx(V.lat, V.lon, V.hRel);
    return host.toLL(ix, iy, host.DZ);
  }

  function openGameCard(key) {
    const s = state[key];
    const V = VENUES[key];
    if (!s || !V) return;
    const live = s.phase === "in";
    const pre = s.phase === "pre";
    const head = pre ? `${esc(s.away)} at ${esc(s.home)}` : `${esc(s.away)} ${esc(s.as)} – ${esc(s.hs)} ${esc(s.home)}`;
    const when = pre
      ? `Starts ${new Date(s.start).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
      : live ? `Live · ${esc(s.detail)}` : "Final";
    openCard({
      kicker: s.league.toUpperCase(),
      title: head,
      body: `<p>${when} at ${esc(V.name)}</p>`
        + (s.tv?.length ? `<p>Broadcast: <strong>${s.tv.map(esc).join(", ")}</strong></p>` : "")
        + (s.gc ? `<p><a href="${esc(s.gc)}" target="_blank" rel="noopener">${s.phase === "post" ? "Recap &amp; box score" : "Live gamecast"} on ESPN ↗</a></p>` : "")
        + `<p class="meta">Scores from ESPN public scoreboard, checked every 2 minutes.</p>`,
    });
  }

  function render() {
    let activeCount = 0;
    for (const [key, V] of Object.entries(VENUES)) {
      const s = state[key];
      const show = enabled && s && (
        s.phase === "in"
        || (s.phase === "post" && Date.now() - (s.ended || 0) < 45 * 60e3)
        || (s.phase === "pre" && s.start - Date.now() < 120 * 60e3)
      );
      if (!show) {
        if (markers.has(key)) {
          markers.get(key).remove();
          markers.delete(key);
        }
        continue;
      }
      activeCount++;
      const live = s.phase === "in";
      const tag = live ? "LIVE" : s.phase === "pre" ? "TONIGHT" : "FINAL";
      const extra = s.phase === "pre"
        ? new Date(s.start).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
        : live ? s.detail : "";
      const html = `<div class="slc-gamepin ${live ? "on" : ""}"><b>${tag}</b>${esc(s.away)} ${s.phase === "pre" ? "at" : `${esc(s.as)}–${esc(s.hs)}`} ${esc(s.home)}${extra ? ` <span>· ${esc(extra)}</span>` : ""}</div>`;
      const icon = L.divIcon({ className: "", html, iconSize: [0, 0] });
      if (markers.has(key)) {
        markers.get(key).setIcon(icon);
      } else {
        const m = L.marker(venueLL(V), { icon, zIndexOffset: 500 }).addTo(host.map);
        m.on("click", () => openGameCard(key));
        markers.set(key, m);
      }
    }
    onCountChange?.(activeCount);
  }

  async function poll() {
    for (const [key, V] of Object.entries(VENUES)) {
      let found = null;
      for (const [sport, league] of V.leagues) {
        try {
          const url = `https://site.api.espn.com/apis/site/v2/sports/${sport}/${league}/scoreboard`;
          const d = await fetch(url).then((r) => (r.ok ? r.json() : null));
          for (const e of d?.events || []) {
            const c = e.competitions?.[0];
            if (!c || !V.match.test(c.venue?.fullName || "")) continue;
            const st = e.status.type;
            const home = c.competitors.find((t) => t.homeAway === "home");
            const away = c.competitors.find((t) => t.homeAway === "away");
            if (!home || !away) continue;
            const gc = (e.links || []).find((l) => (l.rel || []).includes("summary"))?.href || (e.links || [])[0]?.href || null;
            const tv = [...new Set([...(c.broadcasts || []).flatMap((b) => b.names || [])])];
            found = {
              league,
              id: e.id,
              gc,
              tv,
              phase: st.state,
              detail: st.shortDetail,
              home: home.team.shortDisplayName || home.team.abbreviation,
              away: away.team.shortDisplayName || away.team.abbreviation,
              hs: home.score,
              as: away.score,
              start: Date.parse(e.date),
              ended: st.state === "post" ? (state[key]?.ended || Date.now()) : null,
            };
          }
        } catch {}
      }
      state[key] = found;
    }

    if (q) {
      const [k, ph] = q.split(":");
      if (VENUES[k]) {
        const demos = {
          delta: { league: "nhl", home: "Mammoth", away: "Avalanche", hs: "3", as: "2", detail: "3rd 6:42", tv: ["Utah 16"] },
          rice: { league: "ncaaf", home: "Utes", away: "Cougars", hs: "24", as: "17", detail: "Q4 5:18", tv: ["FOX"] },
          aff: { league: "mls", home: "RSL", away: "LAFC", hs: "2", as: "1", detail: "74'", tv: ["Apple TV"] },
        };
        const d = demos[k];
        state[k] = {
          ...d,
          gc: "https://www.espn.com/",
          phase: ph || "in",
          detail: ph === "post" ? "Final" : d.detail,
          start: Date.now() + 30 * 60e3,
          ended: Date.now() - 5 * 60e3,
        };
      }
    }
    render();
  }

  poll();
  setInterval(() => { if (!document.hidden) poll(); }, 2 * 60e3);

  return {
    enable(v) {
      enabled = Boolean(v);
      render();
    },
  };
}
