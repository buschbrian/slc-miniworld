// Deep module isolating Leaflet 1.9 behind a clean viewport & overlay contract.
// Every live layer speaks detail image pixels (at DZ) and screen pixels only, so the
// underlying tile viewer can be swapped (e.g., to OpenSeadragon) in this single file.

export function createMapHost(containerId, cfg, geo) {
  const layers = cfg.layers || {};
  const detailKey = layers.detail ? "detail" : (layers.detail_render ? "detail_render" : null);
  const overKey = layers.overview ? "overview" : (layers.overview_render ? "overview_render" : null);
  const DZ = detailKey ? layers[detailKey].native_zoom : (geo.cam.zoom ?? 8);
  const mainLayer = layers[detailKey || overKey];

  const map = L.map(containerId, {
    crs: L.CRS.Simple,
    minZoom: 0,
    maxZoom: DZ + 1.5,
    zoomSnap: 0.25,
    zoomDelta: 0.5,
    wheelPxPerZoomLevel: 90,
    attributionControl: true,
    zoomControl: false,
  });

  const toLL = (x, y, z = DZ) => map.unproject([x, y], z);
  const boundsOf = (l) => L.latLngBounds(
    toLL(l.bounds_px[0], l.bounds_px[3], l.native_zoom),
    toLL(l.bounds_px[2], l.bounds_px[1], l.native_zoom),
  );

  // Detail JPEG tiles fill unpainted pixels with stitch.py's BG (24, 26, 31). Key them transparent
  // so the overview shows through; WebP tiles with native alpha bypass the pixel loop automatically.
  const KeyedTileLayer = L.TileLayer.extend({
    createTile(coords, done) {
      const c = document.createElement("canvas");
      c.width = c.height = 256;
      const img = new Image();
      img.onload = () => {
        const g = c.getContext("2d", { willReadFrequently: true });
        g.drawImage(img, 0, 0);
        const d = g.getImageData(0, 0, 256, 256);
        const a = d.data;
        for (let i = 0; i < a.length; i += 4) {
          if (Math.abs(a[i] - 24) + Math.abs(a[i + 1] - 26) + Math.abs(a[i + 2] - 31) < 18) {
            a[i + 3] = 0;
          }
        }
        g.putImageData(d, 0, 0);
        done(null, c);
      };
      img.onerror = (e) => done(e, c);
      img.crossOrigin = "anonymous";
      img.src = this.getTileUrl(coords);
      return c;
    },
  });

  const addTile = (l, opts) => {
    const useKeyed = opts.keyed && !/\.webp(\?|$)/i.test(l.path);
    const cleanOpts = {
      minNativeZoom: l.min_zoom,
      maxNativeZoom: l.native_zoom,
      bounds: boundsOf(l),
      tileSize: 256,
      noWrap: true,
      keepBuffer: 4,
      attribution: cfg.attribution || "",
      minZoom: 0,
      maxZoom: DZ + 1.5,
      zIndex: opts.zIndex,
    };
    const layer = useKeyed ? new KeyedTileLayer(l.path, cleanOpts) : L.tileLayer(l.path, cleanOpts);
    return layer.addTo(map);
  };

  if (overKey) addTile(layers[overKey], { zIndex: 1, keyed: false });
  if (detailKey) addTile(layers[detailKey], { zIndex: 2, keyed: Boolean(overKey) });

  const container = map.getContainer();
  const tilePane = map.getPane("tilePane");

  // Full-viewport screen-space overlay container sitting above map tiles and below UI chrome.
  // Screen-space canvases stay rock-steady during drags/zooms without Leaflet CSS transform lag.
  const overlayRoot = document.createElement("div");
  overlayRoot.className = "slc-overlays";
  container.appendChild(overlayRoot);

  const canvasLayers = [];

  function createCanvasLayer(name, zIndex = 420, softDpr = false) {
    const canvas = document.createElement("canvas");
    canvas.className = `slc-canvas slc-canvas-${name}`;
    canvas.style.zIndex = String(zIndex);
    overlayRoot.appendChild(canvas);
    const ctx = canvas.getContext("2d");
    const entry = {
      name,
      canvas,
      ctx,
      softDpr,
      width: 0,
      height: 0,
      dpr: 1,
      resize() {
        const s = map.getSize();
        const maxDpr = window.matchMedia("(pointer: coarse)").matches ? 2 : 2;
        const dpr = softDpr ? 1 : Math.min(window.devicePixelRatio || 1, maxDpr);
        this.width = s.x;
        this.height = s.y;
        this.dpr = dpr;
        const pw = Math.max(1, Math.round(s.x * dpr));
        const ph = Math.max(1, Math.round(s.y * dpr));
        if (canvas.width !== pw || canvas.height !== ph) {
          canvas.width = pw;
          canvas.height = ph;
        }
        canvas.style.width = `${s.x}px`;
        canvas.style.height = `${s.y}px`;
      },
      clear() {
        ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        ctx.clearRect(0, 0, this.width, this.height);
      },
      setVisible(v) {
        canvas.style.display = v ? "" : "none";
      },
    };
    entry.resize();
    canvasLayers.push(entry);
    return entry;
  }

  let zooming = false;
  map.on("resize", () => canvasLayers.forEach((c) => c.resize()));
  map.on("zoomstart", () => { zooming = true; });
  map.on("zoomend", () => { zooming = false; });

  function getScale() {
    return 2 ** (map.getZoom() - DZ);
  }

  function pxPerM() {
    return getScale() * geo.ppm;
  }

  function screenOrigin() {
    // Container point (0, 0) in scaled world pixels at current zoom.
    const tl = map.containerPointToLayerPoint([0, 0]);
    const orig = map.getPixelOrigin();
    return [orig.x + tl.x, orig.y + tl.y];
  }

  function imageToScreen(ix, iy) {
    const k = getScale();
    const [ox, oy] = screenOrigin();
    return [ix * k - ox, iy * k - oy];
  }

  function screenToImage(sx, sy) {
    const k = getScale();
    const [ox, oy] = screenOrigin();
    return [(sx + ox) / k, (sy + oy) / k];
  }

  function visibleImageBounds(padScreenPx = 80) {
    const z = map.getZoom();
    const k = 2 ** (z - DZ);
    const [ox, oy] = screenOrigin();
    const s = map.getSize();
    return {
      z,
      k,
      ox,
      oy,
      w: s.x,
      h: s.y,
      x0: (ox - padScreenPx) / k,
      y0: (oy - padScreenPx) / k,
      x1: (ox + s.x + padScreenPx) / k,
      y1: (oy + s.y + padScreenPx) / k,
    };
  }

  function getCenterImagePx() {
    const c = map.project(map.getCenter(), DZ);
    return [c.x, c.y];
  }

  function getMetersAcross() {
    const s = map.getSize();
    return s.x / Math.max(0.01, pxPerM());
  }

  function zoomForMetersAcross(metersAcross) {
    const s = map.getSize();
    const targetPxPerM = s.x / Math.max(40, Math.min(40000, metersAcross));
    const targetScale = targetPxPerM / geo.ppm;
    return Math.max(0, Math.min(DZ + 1.5, DZ + Math.log2(targetScale)));
  }

  function setViewImagePx(ix, iy, z) {
    map.setView(toLL(ix, iy, DZ), Math.max(0, Math.min(DZ + 1.5, z)), { animate: false });
  }

  function flyToImagePx(ix, iy, z) {
    map.flyTo(toLL(ix, iy, DZ), Math.max(0, Math.min(DZ + 1.5, z)), { duration: 0.75 });
  }

  function flyToLatLon(lat, lon, metersAcross = 650, animate = true) {
    const [ix, iy] = geo.latLonToPx(lat, lon, null);
    const z = zoomForMetersAcross(metersAcross);
    if (animate) map.flyTo(toLL(ix, iy, DZ), z, { duration: 0.8 });
    else map.setView(toLL(ix, iy, DZ), z, { animate: false });
  }

  function fitMainBounds(paddingTopLeft = [16, 76], paddingBottomRight = [16, 68]) {
    if (!mainLayer) return;
    map.fitBounds(boundsOf(mainLayer), { paddingTopLeft, paddingBottomRight });
  }

  // Click dispatch with priority handlers (e.g. planes -> transit -> buildings).
  const clickHandlers = [];
  function onMapClick(priority, fn) {
    clickHandlers.push({ priority, fn });
    clickHandlers.sort((a, b) => b.priority - a.priority);
  }
  map.on("click", async (e) => {
    const t = e.originalEvent?.target;
    if (t && t.closest && t.closest(".slc-bar, .slc-drop, .slc-card, .slc-status, .slc-sq, .slc-minimap, .slc-pin, .slc-gamepin")) {
      return;
    }
    const sx = e.containerPoint.x;
    const sy = e.containerPoint.y;
    const [ix, iy] = screenToImage(sx, sy);
    for (const h of clickHandlers) {
      if (await h.fn({ sx, sy, ix, iy, originalEvent: e.originalEvent })) return;
    }
  });

  function addAttribution(html) {
    map.attributionControl.addAttribution(html);
  }

  return {
    map,
    DZ,
    layers,
    detailKey,
    overKey,
    mainLayer,
    tilePane,
    overlayRoot,
    toLL,
    boundsOf,
    createCanvasLayer,
    getScale,
    pxPerM,
    screenOrigin,
    imageToScreen,
    screenToImage,
    visibleImageBounds,
    getCenterImagePx,
    getMetersAcross,
    zoomForMetersAcross,
    setViewImagePx,
    flyToImagePx,
    flyToLatLon,
    fitMainBounds,
    zoomIn: () => map.zoomIn(0.75),
    zoomOut: () => map.zoomOut(0.75),
    isZooming: () => zooming,
    on: (ev, fn) => map.on(ev, fn),
    off: (ev, fn) => map.off(ev, fn),
    onMapClick,
    addAttribution,
  };
}
