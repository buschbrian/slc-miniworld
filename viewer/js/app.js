// Entry point for Tiny Salt Lake City.
// Boots the frozen orthographic projection, MapHost (Leaflet), HUD, and modular live layers.

import { createGeo, loadOptionalGrids } from "./geo.js";
import { createMapHost } from "./map-host.js";
import { createSound } from "./sound.js";
import { createUI } from "./ui.js";
import { createPlaces } from "./places.js";
import { createMinimap } from "./minimap.js";
import { createAtmosphere } from "./atmosphere.js";
import { createLights } from "./lights.js";
import { createTraffic } from "./traffic.js";
import { createEvents } from "./events.js";
import { createPlanes } from "./planes.js";
import { createTransit } from "./transit.js";
import { initTvMode } from "./tv.js";

(async () => {
  const [cfg, grids] = await Promise.all([
    fetch("config.json", { cache: "no-store" }).then((r) => r.json()),
    loadOptionalGrids("data/"),
  ]);
  const geo = createGeo(cfg.camera || null, grids);
  const host = createMapHost("map", cfg, geo);
  const sound = createSound();

  // Restore initial view from ?at=lat,lon,m or #zoom/x/y, else fit painted bounds.
  const qs = new URLSearchParams(location.search);
  const atParam = qs.get("at");
  const atMatch = atParam && /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(\d+(?:\.\d+)?)m?$/.exec(atParam.trim());
  const hashMatch = location.hash.match(/^#(\d+(?:\.\d+)?)\/(-?\d+)\/(-?\d+)$/);

  if (atMatch) {
    host.flyToLatLon(Number(atMatch[1]), Number(atMatch[2]), Number(atMatch[3]), false);
  } else if (hashMatch) {
    host.setViewImagePx(Number(hashMatch[2]), Number(hashMatch[3]), Number(hashMatch[1]));
  } else {
    host.fitMainBounds([16, 74], [16, 66]);
  }

  window.addEventListener("hashchange", () => {
    const m = location.hash.match(/^#(\d+(?:\.\d+)?)\/(-?\d+)\/(-?\d+)$/);
    if (m) host.setViewImagePx(Number(m[2]), Number(m[3]), Number(m[1]));
  });

  // Layer registry toggled by UI switches
  const controllers = {};
  const ui = createUI({
    host,
    geo,
    cfg,
    sound,
    onLayerToggle(key, on) {
      if (key === "sky") {
        controllers.atmo?.enable(on);
        controllers.lights?.enable(on);
      } else {
        controllers[key]?.enable(on);
      }
    },
  });

  // Minimap & Landmarks
  createMinimap(host, document.getElementById("minimap"));
  const places = createPlaces(host, cfg, ui.openCard);
  controllers.pins = places;
  ui.bindPlaces(places);
  places.enable(ui.setLayerInitial("pins", true));

  // Atmosphere (SunCalc + Open-Meteo weather/snow/AQI) + Night Lights
  const atmo = createAtmosphere(host, (s) => ui.updateAtmo(s));
  const lights = createLights(host, geo, atmo, cfg);
  controllers.atmo = atmo;
  controllers.lights = lights;
  const skyOn = ui.setLayerInitial("sky", true);
  atmo.enable(skyOn);
  lights.enable(skyOn);

  // Live ESPN sports badges
  const events = createEvents(host, geo, cfg, ui.openCard, (n) => ui.updateCounts({ events: n }));
  controllers.events = events;
  events.enable(ui.setLayerInitial("events", true));

  // Live UTA Transit (TRAX, FrontRunner, S-Line, Buses) + TV Mode
  const transit = createTransit(host, geo, ui.openCard, (n, ok) => ui.updateCounts({ transit: n, transitOk: ok }));
  controllers.transit = transit;
  ui.bindTransit(transit);
  const isTv = initTvMode(host, geo, transit);
  transit.enable(isTv ? true : ui.setLayerInitial("transit", true));

  // Live KSLC ADS-B Aircraft
  const planes = createPlanes(host, geo, ui.openCard, (n, ok) => ui.updateCounts({ planes: n, planesOk: ok }));
  controllers.planes = planes;
  planes.enable(ui.setLayerInitial("planes", !isTv));

  // Simulated OSM Street Traffic & Walkers (life.json)
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  try {
    const lifeRes = await fetch("life.json");
    if (!lifeRes.ok) throw new Error(`life.json ${lifeRes.status}`);
    const lifeData = await lifeRes.json();
    lights.setRoadsFromLife(lifeData);
    const traffic = createTraffic(host, geo, lifeData, atmo, () => transit.isLiveRailActive());
    controllers.traffic = traffic;
    traffic.enable(ui.setLayerInitial("traffic", !calm));
    host.addAttribution('Streets © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OSM</a> · Elevation USGS 3DEP');
  } catch {
    ui.setLayerInitial("traffic", false, true, "Run pipeline/life.py to enable street traffic");
  }

  host.addAttribution('Weather <a href="https://open-meteo.com" target="_blank" rel="noopener">Open-Meteo</a> · Transit <a href="https://www.rideuta.com" target="_blank" rel="noopener">UTA</a> · Flights <a href="https://adsb.fi" target="_blank" rel="noopener">adsb.fi</a>');
})();
