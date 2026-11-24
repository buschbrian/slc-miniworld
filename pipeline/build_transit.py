"""Build compact static UTA transit lookup data for the live transit and TV board layers.

Downloads Utah Transit Authority's public static GTFS feed (https://gtfsfeed.rideuta.com/GTFS.zip),
filters to Salt Lake County, simplifies route shapes, and writes viewer/data/uta_transit.json:
  - routes:   route_id -> [short_name, long_name, route_type, color_hex]
  - shapes:   shape_id -> flat delta/rounded [lat, lon] pairs
  - trips:    trip_id  -> [route_id, shape_id, headsign]
  - stations: curated list of TRAX, S-Line, FrontRunner and downtown hub stops (for TV mode)

Usage:
  python pipeline/build_transit.py            # uses cache/uta_gtfs.zip if present
  python pipeline/build_transit.py --refresh  # re-download GTFS.zip
"""
import argparse
import csv
import io
import json
import math
import urllib.request
import zipfile
from collections import defaultdict
from pathlib import Path

from geo import ROOT

GTFS_URL = "https://gtfsfeed.rideuta.com/GTFS.zip"
CACHE_ZIP = ROOT / "cache" / "uta_gtfs.zip"
OUT = ROOT / "viewer" / "data" / "uta_transit.json"
UA = {"User-Agent": "slc-miniworld-transit/1.0"}

# Salt Lake Valley + FrontRunner corridor bbox
BBOX = (40.40, -112.26, 40.96, -111.50)

# Fallback brand colors when GTFS route_color is blank
RAIL_COLORS = {
    "701": "00539f",  # TRAX Blue Line
    "703": "e31837",  # TRAX Red Line
    "704": "00833e",  # TRAX Green Line
    "720": "00a3e0",  # S-Line Streetcar
    "750": "7d2248",  # FrontRunner
}


def download_gtfs(refresh: bool) -> Path:
    if CACHE_ZIP.exists() and not refresh:
        return CACHE_ZIP
    CACHE_ZIP.parent.mkdir(parents=True, exist_ok=True)
    print(f"Downloading {GTFS_URL} ...")
    req = urllib.request.Request(GTFS_URL, headers=UA)
    with urllib.request.urlopen(req, timeout=120) as r:
        CACHE_ZIP.write_bytes(r.read())
    print(f"Saved {CACHE_ZIP} ({CACHE_ZIP.stat().st_size // 1024} KB)")
    return CACHE_ZIP


def in_bbox(lat: float, lon: float) -> bool:
    return BBOX[0] <= lat <= BBOX[2] and BBOX[1] <= lon <= BBOX[3]


def rdp_latlon(pts: list[tuple[float, float]], tol_deg: float = 0.00014) -> list[tuple[float, float]]:
    """Simplify polyline (~14 m tolerance at 40.7 deg N)."""
    if len(pts) < 3:
        return pts
    a, b = pts[0], pts[-1]
    dx, dy = b[1] - a[1], b[0] - a[0]
    norm = math.hypot(dx, dy) or 1.0
    max_d = -1.0
    idx = 0
    for i in range(1, len(pts) - 1):
        d = abs(dy * (pts[i][1] - a[1]) - dx * (pts[i][0] - a[0])) / norm
        if d > max_d:
            max_d = d
            idx = i
    if max_d <= tol_deg:
        return [a, b]
    return rdp_latlon(pts[: idx + 1], tol_deg)[:-1] + rdp_latlon(pts[idx:], tol_deg)


def read_csv(zf: zipfile.ZipFile, name: str):
    with zf.open(name) as f:
        text = io.TextIOWrapper(f, encoding="utf-8-sig", newline="")
        yield from csv.DictReader(text)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--refresh", action="store_true", help="re-download UTA GTFS.zip")
    args = ap.parse_args()

    zip_path = download_gtfs(args.refresh)
    with zipfile.ZipFile(zip_path) as zf:
        # 1. Routes
        routes_all = {}
        for row in read_csv(zf, "routes.txt"):
            rid = row["route_id"].strip()
            short = (row.get("route_short_name") or "").strip()
            long_name = (row.get("route_long_name") or "").strip()
            rtype = int(row.get("route_type") or 3)
            color = (row.get("route_color") or "").strip().lstrip("#").lower()
            if not color or color == "ffffff":
                color = RAIL_COLORS.get(short, "0076c0" if rtype == 3 else "00539f")
            routes_all[rid] = [short or long_name[:8], long_name, rtype, color]

        # 2. Stops inside Salt Lake Valley
        stops_in = {}
        for row in read_csv(zf, "stops.txt"):
            try:
                lat = float(row["stop_lat"])
                lon = float(row["stop_lon"])
            except (KeyError, ValueError):
                continue
            if not in_bbox(lat, lon):
                continue
            sid = row["stop_id"].strip()
            stops_in[sid] = {
                "id": sid,
                "code": (row.get("stop_code") or "").strip(),
                "name": (row.get("stop_name") or "").strip(),
                "lat": round(lat, 5),
                "lon": round(lon, 5),
                "parent": (row.get("parent_station") or "").strip(),
            }

        # 3. Trips
        trips_all = {}
        for row in read_csv(zf, "trips.txt"):
            tid = row["trip_id"].strip()
            rid = row["route_id"].strip()
            shid = (row.get("shape_id") or "").strip()
            head = (row.get("trip_headsign") or "").strip()
            if rid in routes_all:
                trips_all[tid] = (rid, shid, head)

        # 4. Shapes inside Salt Lake Valley
        shape_pts: dict[str, list[tuple[int, float, float]]] = defaultdict(list)
        for row in read_csv(zf, "shapes.txt"):
            try:
                lat = float(row["shape_pt_lat"])
                lon = float(row["shape_pt_lon"])
                seq = int(row["shape_pt_sequence"])
            except (KeyError, ValueError):
                continue
            shape_pts[row["shape_id"].strip()].append((seq, lat, lon))

        shapes_out = {}
        for shid, pts in shape_pts.items():
            pts.sort(key=lambda x: x[0])
            coords = [(la, lo) for _, la, lo in pts]
            if not any(in_bbox(la, lo) for la, lo in coords):
                continue
            simp = rdp_latlon(coords)
            shapes_out[shid] = [round(v, 5) for pair in simp for v in pair]

        # Keep only trips whose shape touches Salt Lake Valley (or rail routes)
        active_trips = {}
        active_routes = {}
        for tid, (rid, shid, head) in trips_all.items():
            rtype = routes_all[rid][2]
            if shid in shapes_out or rtype in (0, 2):
                active_trips[tid] = [rid, shid if shid in shapes_out else "", head]
                active_routes[rid] = routes_all[rid]

        # 5. Rail & hub stations + stop_sequence lookup for rail trips (used by TV mode)
        rail_rids = {rid for rid, meta in active_routes.items() if meta[2] in (0, 1, 2)}
        rail_tids = {tid for tid, t in active_trips.items() if t[0] in rail_rids}
        stop_routes: dict[str, set[str]] = defaultdict(set)
        # Compact map: stop_id -> list of [trip_id, stop_sequence] for rail trips
        station_trip_seqs: dict[str, dict[str, int]] = defaultdict(dict)

        for row in read_csv(zf, "stop_times.txt"):
            tid = row["trip_id"].strip()
            if tid not in rail_tids:
                continue
            sid = row["stop_id"].strip()
            if sid not in stops_in:
                continue
            rid = active_trips[tid][0]
            stop_routes[sid].add(active_routes[rid][0])
            try:
                seq = int(row["stop_sequence"])
                station_trip_seqs[sid][tid] = seq
            except ValueError:
                pass

        # Group child platforms under their station name so each TRAX/FrontRunner station appears once
        grouped: dict[str, dict] = {}
        for sid, rset in stop_routes.items():
            st = stops_in[sid]
            key = st["parent"] or st["name"]
            if key not in grouped:
                grouped[key] = {
                    "id": sid,
                    "ids": [sid],
                    "name": st["name"].replace(" (NB)", "").replace(" (SB)", "").replace(" (EB)", "").replace(" (WB)", ""),
                    "lat": st["lat"],
                    "lon": st["lon"],
                    "routes": sorted(rset),
                }
            else:
                g = grouped[key]
                g["ids"].append(sid)
                g["routes"] = sorted(set(g["routes"]) | rset)

        stations = sorted(grouped.values(), key=lambda x: x["name"])

        # Keep reverse map for TV board: trip_id -> [[seq, stop_id], ...] only for rail stops
        trip_stops = {}
        for sid, tmap in station_trip_seqs.items():
            for tid, seq in tmap.items():
                trip_stops.setdefault(tid, []).append([seq, sid])
        for tid in trip_stops:
            trip_stops[tid].sort()

    OUT.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "v": 1,
        "routes": active_routes,
        "shapes": shapes_out,
        "trips": active_trips,
        "stations": stations,
        "tripStops": trip_stops,
    }
    OUT.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    print(
        f"wrote {OUT.relative_to(ROOT)}: {len(active_routes)} routes, {len(shapes_out)} shapes, "
        f"{len(active_trips)} trips, {len(stations)} rail stations ({OUT.stat().st_size // 1024} KB)"
    )


if __name__ == "__main__":
    main()
