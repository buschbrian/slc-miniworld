// Landmark pins on the map and Places list in the dropdown.

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

export function createPlaces(host, cfg, openCard, onSelect) {
  const main = host.mainLayer;
  const overKey = host.overKey;
  const group = L.layerGroup().addTo(host.map);

  const isInside = (p) => {
    if (!main || !p.px) return false;
    const s = 2 ** (main.native_zoom - p.px[2]);
    return p.px[0] * s >= main.bounds_px[0]
      && p.px[0] * s <= main.bounds_px[2]
      && p.px[1] * s >= main.bounds_px[1]
      && p.px[1] * s <= main.bounds_px[3];
  };

  const painted = [];
  const unpainted = [];

  for (const p of cfg.places || []) {
    const ll = host.toLL(p.px[0], p.px[1], p.px[2]);
    const available = isInside(p) || (overKey && p.level === "overview");
    if (available) {
      const isPark = /park|grove|peak|lake/i.test(p.name);
      const icon = L.divIcon({
        className: "",
        html: `<div class="slc-pin ${isPark ? "park" : ""}">${esc(p.name)}</div>`,
        iconSize: [0, 0],
      });
      const marker = L.marker(ll, { icon, title: p.name, keyboard: true }).addTo(group);
      const open = () => {
        openCard({
          kicker: p.level === "overview" ? "Valley overview" : "Landmark",
          title: esc(p.name),
          body: `<p>${esc(p.blurb || "")}</p>`
            + `<p class="meta">${p.lat.toFixed(4)}° N, ${Math.abs(p.lon).toFixed(4)}° W</p>`,
        });
      };
      marker.on("click", open);
      painted.push({ place: p, ll, marker, open });
    } else {
      unpainted.push(p);
    }
  }

  function flyTo(entry) {
    const targetZ = entry.place.level === "overview" ? host.DZ - 3 : host.DZ - 0.75;
    host.map.flyTo(entry.ll, targetZ, { duration: 0.75 });
    entry.open();
    onSelect?.(entry);
  }

  return {
    painted,
    unpainted,
    flyTo,
    count: painted.length,
    enable(v) {
      if (v) group.addTo(host.map);
      else group.remove();
    },
  };
}
