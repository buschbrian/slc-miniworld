// Top floating bar, popovers (Search, Places, Layers, TV), selection card,
// bottom live status ribbon, Salt Lake street-sign address, right square buttons,
// camera-aligned compass, and ?at=lat,lon,m shareable URLs.

import { weatherLabel } from "./atmosphere.js";

const COUNTY_SQUARES = 20838;
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

export const store = {
  get(k, fallback) {
    try {
      const v = localStorage.getItem("tinyslc." + k);
      return v === null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(k, v) {
    try { localStorage.setItem("tinyslc." + k, JSON.stringify(v)); } catch {}
  },
};

export function createUI({ host, geo, cfg, sound, onLayerToggle }) {
  const bar = document.getElementById("bar");
  const drop = document.getElementById("drop");
  const card = document.getElementById("card");
  const findBox = document.getElementById("findbox");
  const qInput = document.getElementById("q");
  const srList = document.getElementById("sr");
  const snNote = document.getElementById("sn");
  const layersPane = document.getElementById("layers-pane");
  const placesPane = document.getElementById("places-pane");
  const tvPane = document.getElementById("tv-pane");
  const signNS = document.getElementById("sign-ns");
  const signEW = document.getElementById("sign-ew");

  let activeMenu = null;
  let cardCloseCb = null;
  let toastTimer = 0;
  let placesApi = null;
  let transitApi = null;
  let latestCounts = { transit: null, planes: null, events: 0, transitOk: true, planesOk: true };
  let latestAtmo = null;

  // Theme init
  const savedTheme = store.get("theme", "dark");
  document.body.dataset.ui = savedTheme;

  // Camera-aligned true-North compass needle
  {
    const deg = geo.northAngleDeg();
    const el = document.getElementById("compass");
    if (el) {
      el.querySelector(".needle")?.setAttribute("transform", `rotate(${deg.toFixed(1)} 22 22)`);
      const rad = (deg * Math.PI) / 180;
      const lbl = el.querySelector(".lbl");
      if (lbl) {
        lbl.setAttribute("x", (22 + Math.sin(rad) * 14).toFixed(1));
        lbl.setAttribute("y", (22 - Math.cos(rad) * 14).toFixed(1));
      }
      const dirs = ["up", "upper right", "right", "lower right", "down", "lower left", "left", "upper left"];
      const dir = dirs[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
      el.setAttribute("aria-label", `Compass: true north points ${dir} on this map`);
    }
  }

  // Painted progress meter
  const paintedSquares = host.layers[host.detailKey]?.frames ?? 0;
  document.getElementById("count").innerHTML =
    `<b>${paintedSquares.toLocaleString()}</b> of ${COUNTY_SQUARES.toLocaleString()} squares painted`;
  document.getElementById("meter").style.width = `${(100 * paintedSquares / COUNTY_SQUARES).toFixed(2)}%`;
  document.getElementById("st-prog").textContent = `${paintedSquares.toLocaleString()} / ${COUNTY_SQUARES.toLocaleString()} squares`;

  function showToast(msg) {
    let el = document.querySelector(".slc-toast");
    if (!el) {
      el = document.createElement("div");
      el.className = "slc-toast";
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.remove("gone");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("gone"), 2200);
  }

  function closeCard() {
    if (card.hidden) return;
    card.hidden = true;
    if (cardCloseCb) {
      const cb = cardCloseCb;
      cardCloseCb = null;
      cb();
    }
  }

  function openCard({ kicker = "Selected", title, body, onMount, onClose }) {
    closeMenu();
    closeCard();
    card.innerHTML = `<button type="button" class="x" aria-label="Close">×</button>`
      + `<div class="kicker">${esc(kicker)}</div>`
      + `<h2>${title}</h2>${body}`;
    card.hidden = false;
    cardCloseCb = onClose || null;
    card.querySelector(".x").addEventListener("click", () => { sound.click(0.9); closeCard(); });
    onMount?.(card);
  }

  function closeMenu() {
    activeMenu = null;
    drop.hidden = true;
    bar.querySelectorAll("button[data-act]").forEach((b) => b.setAttribute("aria-expanded", "false"));
  }

  function openMenu(name) {
    if (activeMenu === name) { closeMenu(); return; }
    closeCard();
    activeMenu = name;
    drop.hidden = false;
    findBox.hidden = name !== "search";
    srList.hidden = true;
    snNote.hidden = true;
    layersPane.hidden = name !== "layers";
    placesPane.hidden = name !== "places";
    tvPane.hidden = name !== "tv";
    bar.querySelectorAll("button[data-act]").forEach((b) => {
      b.setAttribute("aria-expanded", String(b.dataset.act === name));
    });
    if (name === "search") {
      qInput.value = "";
      renderLocalSearch("");
      setTimeout(() => qInput.focus(), 10);
    } else if (name === "tv") {
      populateTvList();
    }
  }

  // Top bar actions
  bar.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-act]");
    if (!btn) return;
    sound.click();
    const act = btn.dataset.act;
    if (act === "share") {
      const [ix, iy] = host.getCenterImagePx();
      const { lat, lon } = geo.pxToLatLon(ix, iy, 0);
      const m = Math.round(host.getMetersAcross());
      const url = `${location.origin}${location.pathname}?at=${lat.toFixed(5)},${lon.toFixed(5)},${m}m`;
      navigator.clipboard?.writeText(url).then(
        () => showToast("Link copied to this view"),
        () => showToast(url),
      );
      return;
    }
    openMenu(act);
  });

  // Right-hand square controls
  const soundBtn = document.querySelector('#sq [data-act="sound"]');
  const syncSoundBtn = () => {
    if (!soundBtn) return;
    const on = sound.isOn();
    soundBtn.setAttribute("aria-pressed", String(on));
    soundBtn.setAttribute("aria-label", on ? "Sound on" : "Sound off");
    soundBtn.title = on ? "Sound on" : "Sound off";
  };
  syncSoundBtn();

  document.getElementById("sq").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-act]");
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === "sound") {
      sound.toggle();
      syncSoundBtn();
      return;
    }
    sound.click();
    if (act === "in") host.zoomIn();
    else if (act === "out") host.zoomOut();
    else if (act === "theme") {
      const next = document.body.dataset.ui === "light" ? "dark" : "light";
      document.body.dataset.ui = next;
      store.set("theme", next);
    } else if (act === "full") {
      if (document.fullscreenElement) document.exitFullscreen?.();
      else document.documentElement.requestFullscreen?.().catch(() => {});
    }
  });

  // Layer switches
  layersPane.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-layer]");
    if (!btn || btn.disabled) return;
    sound.click(1.1);
    const key = btn.dataset.layer;
    const next = btn.getAttribute("aria-pressed") !== "true";
    btn.setAttribute("aria-pressed", String(next));
    store.set("layer." + key, next);
    onLayerToggle?.(key, next);
  });

  function setLayerInitial(key, defaultOn, disabled = false, subNote = null) {
    const btn = layersPane.querySelector(`button[data-layer="${key}"]`);
    if (!btn) return defaultOn;
    if (disabled) {
      btn.disabled = true;
      btn.setAttribute("aria-pressed", "false");
      if (subNote) btn.querySelector(".l-sub").textContent = subNote;
      return false;
    }
    const val = store.get("layer." + key, defaultOn);
    btn.setAttribute("aria-pressed", String(val));
    return val;
  }

  function setLayerCount(key, text) {
    const el = document.getElementById("n-" + key);
    if (el) el.textContent = text;
  }

  // Search (instant local places + debounced Nominatim Salt Lake County geocoder)
  let searchTimer = 0;
  let searchAbort = null;

  function renderLocalSearch(q) {
    const ql = q.trim().toLowerCase();
    const hits = (placesApi?.painted || []).filter((e) => !ql || e.place.name.toLowerCase().includes(ql));
    srList.innerHTML = "";
    for (const entry of hits.slice(0, 7)) {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.type = "button";
      b.innerHTML = `${esc(entry.place.name)}<small>${esc(entry.place.blurb || "Landmark")}</small>`;
      b.addEventListener("click", () => {
        sound.click();
        closeMenu();
        placesApi.flyTo(entry);
      });
      li.appendChild(b);
      srList.appendChild(li);
    }
    srList.hidden = srList.children.length === 0;
    snNote.hidden = ql.length > 0 || srList.children.length > 0;
  }

  qInput.addEventListener("input", () => {
    const q = qInput.value.trim();
    renderLocalSearch(q);
    clearTimeout(searchTimer);
    if (searchAbort) searchAbort.abort();
    if (q.length < 3) { snNote.hidden = true; return; }

    snNote.textContent = "Searching Salt Lake County…";
    snNote.hidden = false;
    searchTimer = setTimeout(async () => {
      searchAbort = new AbortController();
      try {
        const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(q)}&viewbox=-112.24,40.92,-111.55,40.42&bounded=1&limit=5`;
        const res = await fetch(url, { signal: searchAbort.signal });
        if (!res.ok) throw 0;
        const list = await res.json();
        snNote.hidden = true;
        for (const item of list) {
          const lat = parseFloat(item.lat);
          const lon = parseFloat(item.lon);
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
          const parts = (item.display_name || "").split(",").map((s) => s.trim());
          const li = document.createElement("li");
          const b = document.createElement("button");
          b.type = "button";
          b.innerHTML = `${esc(parts[0])}<small>${esc(parts.slice(1, 3).join(", "))}</small>`;
          b.addEventListener("click", () => {
            sound.click();
            closeMenu();
            host.flyToLatLon(lat, lon, 520);
            openCard({
              kicker: "Search result",
              title: esc(parts[0]),
              body: `<p>${esc(parts.slice(1, 4).join(", "))}</p>`
                + `<p class="meta">Geocoded via OpenStreetMap Nominatim.</p>`,
            });
          });
          li.appendChild(b);
          srList.appendChild(li);
        }
        srList.hidden = srList.children.length === 0;
        if (!srList.children.length) {
          snNote.textContent = "No matching place found in Salt Lake County.";
          snNote.hidden = false;
        }
      } catch (err) {
        if (err?.name !== "AbortError") {
          snNote.textContent = "Search unavailable right now.";
          snNote.hidden = false;
        }
      }
    }, 340);
  });

  // Places popover binding
  function bindPlaces(api) {
    placesApi = api;
    setLayerCount("pins", String(api.count));
    const list = document.getElementById("places-list");
    const later = document.getElementById("later");
    const laterList = document.getElementById("later-list");
    list.innerHTML = "";
    laterList.innerHTML = "";
    for (const entry of api.painted) {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.type = "button";
      b.innerHTML = `${esc(entry.place.name)}${entry.place.level === "overview" ? "<small>Valley overview</small>" : ""}`;
      b.addEventListener("click", () => {
        sound.click();
        closeMenu();
        api.flyTo(entry);
      });
      li.appendChild(b);
      list.appendChild(li);
    }
    if (api.unpainted.length) {
      later.hidden = false;
      later.querySelector("summary").textContent = `Not painted yet (${api.unpainted.length})`;
      for (const p of api.unpainted) {
        const li = document.createElement("li");
        li.textContent = p.name;
        laterList.appendChild(li);
      }
    }
  }

  // TV station picker popover
  function bindTransit(api) {
    transitApi = api;
  }

  function populateTvList() {
    const list = document.getElementById("tv-list");
    const stations = transitApi?.getStatic()?.stations || [];
    if (!stations.length) {
      list.innerHTML = `<li class="slc-note">Run <code>python pipeline/build_transit.py</code> to load UTA TRAX &amp; FrontRunner stations.</li>`;
      return;
    }
    list.innerHTML = "";
    for (const st of stations.slice(0, 30)) {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.type = "button";
      b.innerHTML = `${esc(st.name)}<small>Routes: ${esc((st.routes || []).join(", "))}</small>`;
      b.addEventListener("click", () => {
        sound.click();
        location.search = `?tv=${encodeURIComponent(st.id)}`;
      });
      li.appendChild(b);
      list.appendChild(li);
    }
  }

  // Street sign + URL state sync
  function updateMove() {
    const [ix, iy] = host.getCenterImagePx();
    const addr = geo.gridAddress(ix, iy);
    signNS.textContent = addr.ns;
    signEW.textContent = addr.ew;
  }
  host.on("move", updateMove);
  host.on("moveend", () => {
    const [ix, iy] = host.getCenterImagePx();
    const hash = `#${host.map.getZoom().toFixed(2)}/${Math.round(ix)}/${Math.round(iy)}`;
    history.replaceState(null, "", location.pathname + location.search + hash);
  });
  updateMove();

  // Bottom status ribbon
  const stTime = document.getElementById("st-time");
  const stWx = document.getElementById("st-wx");
  const stAqi = document.getElementById("st-aqi");
  const stLive = document.getElementById("st-live");

  function updateStatusRibbon() {
    stTime.textContent = new Date().toLocaleTimeString("en-US", {
      hour: "numeric", minute: "2-digit", timeZone: "America/Denver",
    }) + " MT";

    if (latestAtmo) {
      const wx = latestAtmo.wx;
      const aq = latestAtmo.aq;
      const isFog = wx.code === 45 || wx.code === 48 || wx.visibility < 2500;
      const parts = [];
      if (wx.temp != null) parts.push(`${Math.round(wx.temp)}°F`);
      parts.push(weatherLabel(wx.code, isFog));
      parts.push(latestAtmo.phase);
      stWx.textContent = parts.join(" · ");
      setLayerCount("sky", wx.temp != null ? `${Math.round(wx.temp)}°F` : latestAtmo.phase);

      if (aq?.aqi != null) {
        stAqi.hidden = false;
        stAqi.textContent = `AQI ${Math.round(aq.aqi)}`;
        stAqi.className = "st-item st-aqi " + (aq.aqi <= 50 ? "good" : aq.aqi <= 100 ? "mod" : "bad");
      } else {
        stAqi.hidden = true;
      }
    }

    const liveParts = [];
    if (latestCounts.transit > 0) liveParts.push(`${latestCounts.transit} transit`);
    if (latestCounts.planes > 0) liveParts.push(`${latestCounts.planes} planes`);
    if (liveParts.length) {
      stLive.hidden = false;
      stLive.textContent = liveParts.join(" · ");
    } else {
      stLive.hidden = true;
    }
  }

  setInterval(updateStatusRibbon, 15000);
  updateStatusRibbon();

  // Keyboard shortcuts
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (activeMenu) closeMenu();
      else if (!card.hidden) closeCard();
    } else if (e.key === "/" && document.activeElement?.tagName !== "INPUT") {
      e.preventDefault();
      openMenu("search");
    } else if ((e.key === "+" || e.key === "=") && document.activeElement?.tagName !== "INPUT") {
      host.zoomIn();
    } else if (e.key === "-" && document.activeElement?.tagName !== "INPUT") {
      host.zoomOut();
    }
  });

  return {
    openCard,
    closeCard,
    bindPlaces,
    bindTransit,
    setLayerInitial,
    setLayerCount,
    updateAtmo(s) {
      latestAtmo = s;
      updateStatusRibbon();
    },
    updateCounts(patch) {
      latestCounts = { ...latestCounts, ...patch };
      if (patch.transit !== undefined) {
        setLayerCount("transit", patch.transitOk === false ? "off" : String(patch.transit));
      }
      if (patch.planes !== undefined) {
        setLayerCount("planes", patch.planesOk === false ? "off" : String(patch.planes));
      }
      if (patch.events !== undefined) {
        setLayerCount("events", patch.events ? `${patch.events} live` : "quiet");
      }
      updateStatusRibbon();
    },
  };
}
