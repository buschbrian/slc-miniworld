// Real sky, weather, snow, and Salt Lake Valley inversion haze.
// Light follows actual solar altitude over Salt Lake City via an SVG feColorMatrix
// applied to the map tile pane (so HUD chrome stays crisp and readable).
// Live weather + air quality come client-direct from Open-Meteo (zero API key).
// Preview overrides: ?sun=-4, ?time=2026-11-24T17:15, ?weather=clear|cloudy|rain|snow|inversion|fog

const LAT = 40.770455;
const LON = -111.891907;

// Solar altitude in degrees (SunCalc formulation).
export function sunAltitudeDeg(date, lat = LAT, lon = LON) {
  const rad = Math.PI / 180;
  const d = date / 864e5 - 0.5 + 2440588 - 2451545;
  const M = rad * (357.5291 + 0.98560028 * d);
  const L = M + rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M)) + rad * 102.9372 + Math.PI;
  const e = rad * 23.4397;
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const ra = Math.atan2(Math.sin(L) * Math.cos(e), Math.cos(L));
  const H = rad * (280.16 + 360.9856235 * d) + rad * lon - ra;
  const phi = rad * lat;
  return Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H)) / rad;
}

// Keyframes: [altDeg, multiplyRgb, strength, vehicleBrightness]
// Warm rose/gold tint around 0..6 deg evokes Wasatch alpenglow at sunset/sunrise.
const LIGHT_KEYS = [
  [-18, [44, 58, 106], 0.78, 0.58],   // deep night
  [-10, [58, 72, 128], 0.68, 0.64],   // late blue hour
  [-5, [104, 92, 152], 0.48, 0.74],   // dusk / dawn
  [-1, [206, 134, 136], 0.30, 0.85],  // Wasatch alpenglow
  [5, [255, 196, 148], 0.20, 0.94],   // golden hour
  [14, [255, 238, 214], 0.07, 1.0],
  [24, [255, 255, 255], 0.0, 1.0],    // full day
];

function evalLight(alt) {
  if (alt <= LIGHT_KEYS[0][0]) return LIGHT_KEYS[0];
  if (alt >= LIGHT_KEYS[LIGHT_KEYS.length - 1][0]) return LIGHT_KEYS[LIGHT_KEYS.length - 1];
  let i = 1;
  while (LIGHT_KEYS[i][0] < alt) i++;
  const a = LIGHT_KEYS[i - 1];
  const b = LIGHT_KEYS[i];
  const f = (alt - a[0]) / (b[0] - a[0]);
  return [
    alt,
    a[1].map((v, k) => v + (b[1][k] - v) * f),
    a[2] + (b[2] - a[2]) * f,
    a[3] + (b[3] - a[3]) * f,
  ];
}

export function weatherLabel(code, isFog) {
  if (isFog && code < 45) return "Fog";
  if (code === 0) return "Clear";
  if (code <= 2) return "Partly cloudy";
  if (code === 3) return "Overcast";
  if (code === 45 || code === 48) return "Fog";
  if (code >= 51 && code <= 57) return "Drizzle";
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return "Rain";
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "Snow";
  if (code >= 95) return "Storm";
  return "Cloudy";
}

export function skyPhase(alt, date) {
  if (alt > 6) return "Day";
  if (alt > -0.8) return "Golden hour";
  if (alt > -6) return date.getHours() < 12 ? "Dawn" : "Dusk";
  if (alt > -12) return "Blue hour";
  return "Night";
}

export function createAtmosphere(host, onStateChange) {
  const q = new URLSearchParams(location.search);
  const forcedWeather = q.get("weather");

  // SVG feColorMatrix tint on Leaflet's tilePane.
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", "0");
  svg.setAttribute("height", "0");
  svg.style.position = "absolute";
  const flt = document.createElementNS(ns, "filter");
  flt.setAttribute("id", "slc-sky-tint");
  flt.setAttribute("color-interpolation-filters", "sRGB");
  const mat = document.createElementNS(ns, "feColorMatrix");
  mat.setAttribute("type", "matrix");
  mat.setAttribute("values", "1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 1 0");
  flt.appendChild(mat);
  svg.appendChild(flt);
  document.body.appendChild(svg);

  const hazeLayer = host.createCanvasLayer("haze", 435, true);
  const precipLayer = host.createCanvasLayer("precip", 465, false);

  let enabled = true;
  let lastMat = "";
  let raf = 0;
  let lastT = performance.now();

  let wx = {
    temp: null,
    code: 0,
    cloud: 0,
    visibility: 20000,
    precip: 0,
    snowfall: 0,
    windMph: 4,
    windDir: 315,
    loaded: false,
  };
  let aq = { aqi: null, pm25: null, loaded: false };
  let fetchedAt = 0;

  const state = {
    alt: 30,
    phase: "Day",
    night: false,
    nightFactor: 0,
    vehicleBrightness: 1,
    wx,
    aq,
    enabled: true,
  };

  function applyForced() {
    if (!forcedWeather) return false;
    const presets = {
      clear: { code: 0, cloud: 5, visibility: 24000, precip: 0, snowfall: 0, temp: 62, windMph: 5, windDir: 310 },
      cloudy: { code: 3, cloud: 92, visibility: 16000, precip: 0, snowfall: 0, temp: 50, windMph: 8, windDir: 290 },
      rain: { code: 63, cloud: 100, visibility: 6000, precip: 1.4, snowfall: 0, temp: 46, windMph: 11, windDir: 270 },
      snow: { code: 73, cloud: 100, visibility: 2500, precip: 0, snowfall: 1.6, temp: 27, windMph: 7, windDir: 320 },
      fog: { code: 45, cloud: 100, visibility: 600, precip: 0, snowfall: 0, temp: 31, windMph: 2, windDir: 180 },
      inversion: { code: 2, cloud: 40, visibility: 4200, precip: 0, snowfall: 0, temp: 26, windMph: 2, windDir: 170 },
    };
    if (presets[forcedWeather]) {
      wx = { ...wx, ...presets[forcedWeather], loaded: true };
      if (forcedWeather === "inversion") aq = { aqi: 138, pm25: 50.5, loaded: true };
      state.wx = wx;
      state.aq = aq;
      onStateChange?.(state);
      return true;
    }
    return false;
  }

  async function fetchWeather() {
    if (applyForced()) return;
    try {
      const wxUrl = `https://api.open-meteo.com/v1/forecast?latitude=${LAT}&longitude=${LON}`
        + "&current=temperature_2m,weather_code,cloud_cover,visibility,precipitation,snowfall,wind_speed_10m,wind_direction_10m"
        + "&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=America%2FDenver";
      const aqUrl = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${LAT}&longitude=${LON}&current=us_aqi,pm2_5`;
      const [wr, ar] = await Promise.all([
        fetch(wxUrl).then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch(aqUrl).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      ]);
      if (wr?.current) {
        const c = wr.current;
        wx = {
          temp: c.temperature_2m,
          code: c.weather_code ?? 0,
          cloud: c.cloud_cover ?? 0,
          visibility: c.visibility ?? 20000,
          precip: c.precipitation ?? 0,
          snowfall: c.snowfall ?? 0,
          windMph: c.wind_speed_10m ?? 4,
          windDir: c.wind_direction_10m ?? 315,
          loaded: true,
        };
        state.wx = wx;
      }
      if (ar?.current) {
        aq = {
          aqi: ar.current.us_aqi ?? null,
          pm25: ar.current.pm2_5 ?? null,
          loaded: true,
        };
        state.aq = aq;
      }
      fetchedAt = Date.now();
      onStateChange?.(state);
    } catch {
      setTimeout(fetchWeather, 45e3);
    }
  }

  fetchWeather();
  setInterval(fetchWeather, 10 * 60e3);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && Date.now() - fetchedAt > 5 * 60e3) fetchWeather();
  });

  // Valley haze/cloud puffs anchored in screen-relative wrap coordinates.
  const puffs = Array.from({ length: 28 }, () => ({
    x: Math.random(),
    y: Math.random(),
    r: 0.16 + Math.random() * 0.22,
    a: 0.35 + Math.random() * 0.55,
    s: 0.5 + Math.random() * 0.8,
  }));

  const drops = Array.from({ length: 240 }, () => ({
    x: Math.random(),
    y: Math.random(),
    l: 0.55 + Math.random() * 0.9,
    phase: Math.random() * 6.28,
  }));

  const reduceMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function clearTint() {
    if (host.tilePane && host.tilePane.style.filter) {
      host.tilePane.style.filter = "";
      lastMat = "";
    }
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.08, (now - lastT) / 1000);
    lastT = now;

    const at = q.get("time") ? new Date(q.get("time")) : new Date();
    const alt = q.has("sun") ? Number(q.get("sun")) : sunAltitudeDeg(at);
    const [, rgb, baseStrength, vb] = evalLight(alt);
    const isFog = wx.code === 45 || wx.code === 48 || wx.visibility < 2500;
    const pm25 = aq.pm25 ?? 0;
    const inversion = pm25 > 18 ? Math.min(1, (pm25 - 18) / 42) : 0;

    state.alt = alt;
    state.phase = skyPhase(alt, at);
    state.night = alt < -5;
    state.nightFactor = Math.max(0, Math.min(1, (-alt - 1.5) / 8));
    state.vehicleBrightness = enabled ? vb : 1;
    state.enabled = enabled;

    if (!enabled) {
      clearTint();
      hazeLayer.clear();
      precipLayer.clear();
      return;
    }

    // Apply SVG color matrix to Leaflet's tilePane.
    const overcast = Math.min(1, (wx.cloud || 0) / 100) * 0.55 + (isFog ? 0.25 : 0);
    const strength = Math.min(0.88, baseStrength + overcast * 0.11);
    const k = rgb.map((v) => (1 - strength + strength * (v * (1 - overcast * 0.1)) / 255).toFixed(3)).join(",");
    if (k !== lastMat) {
      lastMat = k;
      const [r, g, b] = k.split(",");
      mat.setAttribute("values", `${r} 0 0 0 0  0 ${g} 0 0 0  0 0 ${b} 0 0  0 0 0 1 0`);
    }
    if (host.tilePane && host.tilePane.style.filter !== "url(#slc-sky-tint)") {
      host.tilePane.style.filter = "url(#slc-sky-tint)";
    }

    // Haze / fog / Salt Lake winter inversion veil (thins out when zoomed in to street level).
    const across = host.getMetersAcross();
    const zoomScale = Math.max(0.14, Math.min(1, (across - 350) / 2200));
    const fogThick = isFog ? Math.min(0.85, Math.max(0.28, 1 - wx.visibility / 3000)) : 0;
    const invThick = inversion * 0.52;
    const cloudVeil = wx.cloud > 82 ? 0.10 : 0;
    const thick = zoomScale * Math.max(fogThick, invThick, cloudVeil);

    hazeLayer.clear();
    if (thick > 0.01) {
      const ctx = hazeLayer.ctx;
      const cw = hazeLayer.width;
      const ch = hazeLayer.height;
      const isInv = invThick > fogThick;
      // Inversion reads slightly warmer/smokier than crisp mountain fog.
      const col = state.night
        ? (isInv ? "165,168,192" : "180,192,218")
        : (isInv ? "214,206,192" : "242,246,250");
      const drift = reduceMotion() ? 0 : (0.004 + (wx.windMph || 3) * 0.0008);
      for (const p of puffs) {
        p.x = (p.x + drift * dt * p.s) % 1.4;
        const sx = (p.x - 0.2) * cw;
        const sy = p.y * ch;
        const sr = p.r * Math.max(cw, ch);
        const gr = ctx.createRadialGradient(sx, sy, 0, sx, sy, sr);
        gr.addColorStop(0, `rgba(${col},${(thick * 0.42 * p.a).toFixed(3)})`);
        gr.addColorStop(1, `rgba(${col},0)`);
        ctx.fillStyle = gr;
        ctx.fillRect(sx - sr, sy - sr, sr * 2, sr * 2);
      }
      ctx.fillStyle = `rgba(${col},${(thick * 0.24).toFixed(3)})`;
      ctx.fillRect(0, 0, cw, ch);
    }

    // Rain & falling snow.
    const snowCode = (wx.code >= 71 && wx.code <= 77) || wx.code === 85 || wx.code === 86;
    const snowRate = Math.max(wx.snowfall || 0, snowCode ? 0.8 : 0);
    const rainCode = { 51: 0.2, 53: 0.35, 55: 0.5, 61: 0.4, 63: 0.9, 65: 1.5, 80: 0.5, 81: 1.0, 82: 1.5, 95: 1.6 }[wx.code] || 0;
    const rainRate = snowRate > 0.05 ? 0 : Math.max(wx.precip || 0, rainCode);

    precipLayer.clear();
    if (!reduceMotion() && (snowRate > 0.05 || rainRate > 0.05)) {
      const ctx = precipLayer.ctx;
      const cw = precipLayer.width;
      const ch = precipLayer.height;
      if (snowRate > 0.05) {
        const count = Math.min(drops.length, Math.round(55 + snowRate * 95));
        ctx.fillStyle = state.night ? "rgba(218, 228, 245, 0.72)" : "rgba(255, 255, 255, 0.85)";
        for (let i = 0; i < count; i++) {
          const d = drops[i];
          d.y += dt * (0.14 + d.l * 0.10);
          d.x += dt * (0.02 + Math.sin(now * 0.0014 + d.phase) * 0.028);
          if (d.y > 1.02) { d.y = -0.02; d.x = Math.random(); }
          if (d.x > 1.02) d.x -= 1.04;
          if (d.x < -0.02) d.x += 1.04;
          const r = 1.2 + d.l * 1.4;
          ctx.beginPath();
          ctx.arc(d.x * cw, d.y * ch, r, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        const count = Math.min(drops.length, Math.round(65 + rainRate * 110));
        ctx.strokeStyle = state.night ? "rgba(195, 212, 240, 0.36)" : "rgba(245, 250, 255, 0.45)";
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        for (let i = 0; i < count; i++) {
          const d = drops[i];
          d.y += dt * 1.55 * d.l;
          d.x += dt * 0.16;
          if (d.y > 1.02) { d.y = -0.02; d.x = Math.random(); }
          if (d.x > 1.02) d.x -= 1.04;
          const x = d.x * cw;
          const y = d.y * ch;
          ctx.moveTo(x, y);
          ctx.lineTo(x - 3 * d.l, y - 14 * d.l);
        }
        ctx.stroke();
      }
    }
  }

  raf = requestAnimationFrame(frame);

  return {
    state,
    enable(v) {
      enabled = Boolean(v);
      state.enabled = enabled;
      if (!enabled) {
        clearTint();
        hazeLayer.clear();
        precipLayer.clear();
      }
      onStateChange?.(state);
    },
    destroy() {
      cancelAnimationFrame(raf);
      clearTint();
    },
  };
}
