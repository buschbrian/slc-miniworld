"""Local development server for viewer/ with live /api/* proxies matching deploy/functions/api/.

Runs Tiny Salt Lake City locally with zero npm/wrangler setup while serving live KSLC ADS-B
aircraft (/api/planes) and live UTA GTFS-RT transit (/api/transit, /api/board).

Usage:
  python scripts/dev_server.py            # http://localhost:8000/viewer/
  python scripts/dev_server.py --port 8080
"""
import argparse
import http.server
import json
import struct
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
UA = {"User-Agent": "slc-miniworld-dev/1.0"}
ADSB_URL = "https://opendata.adsb.fi/api/v2/lat/40.7884/lon/-111.9779/dist/25"
UTA_VEH_URL = "https://apps.rideuta.com/tms/gtfs/Vehicle"
UTA_TRIP_URL = "https://apps.rideuta.com/tms/gtfs/TripUpdate"
BBOX = (40.40, 40.96, -112.26, -111.50)

_cache: dict[str, tuple[float, bytes]] = {}


def cached_get(key: str, ttl: float, builder):
    now = time.time()
    hit = _cache.get(key)
    if hit and now - hit[0] < ttl:
        return hit[1]
    body = builder()
    _cache[key] = (now, body)
    return body


# ---- minimal GTFS-RT protobuf decoder (mirrors deploy/lib/gtfs-rt.js) ----

def _varint(buf: bytes, pos: int) -> tuple[int, int]:
    val = 0
    shift = 0
    while pos < len(buf):
        b = buf[pos]
        pos += 1
        val |= (b & 0x7F) << shift
        if not (b & 0x80):
            break
        shift += 7
    return val, pos


def _fields(buf: bytes, start: int, end: int):
    pos = start
    while pos < end:
        tag, pos = _varint(buf, pos)
        field, wire = tag >> 3, tag & 7
        if wire == 0:
            v, pos = _varint(buf, pos)
            yield field, wire, v
        elif wire == 1:
            yield field, wire, buf[pos:pos + 8]
            pos += 8
        elif wire == 2:
            ln, pos = _varint(buf, pos)
            yield field, wire, (pos, pos + ln)
            pos += ln
        elif wire == 5:
            yield field, wire, buf[pos:pos + 4]
            pos += 4
        else:
            break


def _decode_gtfs_rt(raw: bytes) -> dict:
    ts = 0
    vehicles = []
    updates = []
    for f, w, v in _fields(raw, 0, len(raw)):
        if f == 1 and w == 2:
            for hf, hw, hv in _fields(raw, v[0], v[1]):
                if hf == 3 and hw == 0:
                    ts = hv
        elif f == 2 and w == 2:
            eid = ""
            for ef, ew, ev in _fields(raw, v[0], v[1]):
                if ef == 1 and ew == 2:
                    eid = raw[ev[0]:ev[1]].decode("utf-8", "replace")
                elif ef == 4 and ew == 2:
                    rec = {"id": eid, "lbl": eid, "trip": "", "route": "", "lat": None, "lon": None, "brg": 0, "spd": 0.0, "ts": ts}
                    for vf, vw, vv in _fields(raw, ev[0], ev[1]):
                        if vf == 1 and vw == 2:
                            for tf, tw, tv in _fields(raw, vv[0], vv[1]):
                                if tf == 1 and tw == 2:
                                    rec["trip"] = raw[tv[0]:tv[1]].decode("utf-8", "replace")
                                elif tf == 5 and tw == 2:
                                    rec["route"] = raw[tv[0]:tv[1]].decode("utf-8", "replace")
                        elif vf == 2 and vw == 2:
                            for pf, pw, pv in _fields(raw, vv[0], vv[1]):
                                if pw == 5 and len(pv) == 4:
                                    fl = struct.unpack("<f", pv)[0]
                                    if pf == 1:
                                        rec["lat"] = round(fl, 5)
                                    elif pf == 2:
                                        rec["lon"] = round(fl, 5)
                                    elif pf == 3:
                                        rec["brg"] = round(fl)
                                    elif pf == 5:
                                        rec["spd"] = round(fl, 1)
                        elif vf == 5 and vw == 0:
                            rec["ts"] = vv
                        elif vf == 8 and vw == 2:
                            for df, dw, dv in _fields(raw, vv[0], vv[1]):
                                if df == 1 and dw == 2:
                                    rec["id"] = raw[dv[0]:dv[1]].decode("utf-8", "replace")
                                elif df == 2 and dw == 2:
                                    rec["lbl"] = raw[dv[0]:dv[1]].decode("utf-8", "replace")
                    if rec["lat"] is not None and BBOX[0] <= rec["lat"] <= BBOX[1] and BBOX[2] <= rec["lon"] <= BBOX[3]:
                        vehicles.append(rec)
                elif ef == 3 and ew == 2:
                    tu = {"trip": "", "route": "", "stops": []}
                    for uf, uw, uv in _fields(raw, ev[0], ev[1]):
                        if uf == 1 and uw == 2:
                            for tf, tw, tv in _fields(raw, uv[0], uv[1]):
                                if tf == 1 and tw == 2:
                                    tu["trip"] = raw[tv[0]:tv[1]].decode("utf-8", "replace")
                                elif tf == 5 and tw == 2:
                                    tu["route"] = raw[tv[0]:tv[1]].decode("utf-8", "replace")
                        elif uf == 2 and uw == 2:
                            st = {"seq": None, "id": "", "arr": 0, "dep": 0, "dly": 0}
                            for sf, sw, sv in _fields(raw, uv[0], uv[1]):
                                if sf == 1 and sw == 0:
                                    st["seq"] = sv
                                elif sf == 4 and sw == 2:
                                    st["id"] = raw[sv[0]:sv[1]].decode("utf-8", "replace")
                                elif sf in (2, 3) and sw == 2:
                                    for af, aw, av in _fields(raw, sv[0], sv[1]):
                                        if af == 1 and aw == 0:
                                            st["dly"] = av - 4294967296 if av > 2147483647 else av
                                        elif af == 2 and aw == 0:
                                            if sf == 2:
                                                st["arr"] = av
                                            else:
                                                st["dep"] = av
                            if not st["arr"]:
                                st["arr"] = st["dep"]
                            if not st["dep"]:
                                st["dep"] = st["arr"]
                            tu["stops"].append(st)
                    if tu["trip"] and tu["stops"]:
                        updates.append(tu)
    return {"ts": ts, "vehicles": vehicles, "updates": updates}


def fetch_planes() -> bytes:
    req = urllib.request.Request(ADSB_URL, headers=UA)
    with urllib.request.urlopen(req, timeout=10) as r:
        raw = json.loads(r.read())
    ac = []
    for a in raw.get("aircraft", []):
        lat, lon = a.get("lat"), a.get("lon")
        if not isinstance(lat, (int, float)) or not isinstance(lon, (int, float)):
            continue
        alt_b = a.get("alt_baro")
        alt = 4226 if alt_b == "ground" else (alt_b if isinstance(alt_b, (int, float)) else a.get("alt_geom"))
        if not isinstance(alt, (int, float)) or alt > 22000:
            continue
        ac.append({
            "h": a.get("hex", ""),
            "f": (a.get("flight") or "").strip(),
            "r": a.get("r") or "",
            "t": a.get("t") or "",
            "c": a.get("category") or "",
            "lat": lat,
            "lon": lon,
            "alt": round(alt),
            "gnd": 1 if alt_b == "ground" else 0,
            "gs": round(float(a.get("gs") or 0), 1),
            "trk": round(float(a.get("track") or a.get("calc_track") or 0), 1),
            "vr": round(float(a.get("baro_rate") or a.get("geom_rate") or 0)),
            "age": round(float(a.get("seen_pos") or a.get("seen") or 0), 1),
            "desc": a.get("desc") or "",
            "op": a.get("ownOp") or "",
        })
    now = int(raw.get("now", time.time()) * 1000)
    return json.dumps({"now": now, "src": "adsb.fi", "ac": ac}).encode()


def fetch_transit() -> bytes:
    req = urllib.request.Request(UTA_VEH_URL, headers=UA)
    with urllib.request.urlopen(req, timeout=12) as r:
        dec = _decode_gtfs_rt(r.read())
    return json.dumps({
        "now": int(time.time() * 1000),
        "feedTs": dec["ts"] * 1000,
        "src": "UTA GTFS-RT",
        "vehicles": dec["vehicles"],
    }).encode()


def fetch_board() -> bytes:
    req = urllib.request.Request(UTA_TRIP_URL, headers=UA)
    with urllib.request.urlopen(req, timeout=12) as r:
        dec = _decode_gtfs_rt(r.read())
    return json.dumps({
        "now": int(time.time() * 1000),
        "feedTs": dec["ts"] * 1000,
        "updates": dec["updates"],
    }).encode()


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def send_json(self, body: bytes, status: int = 200):
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        p = parsed.path
        if p in ("/api/planes", "/viewer/api/planes"):
            try:
                self.send_json(cached_get("planes", 5, fetch_planes))
            except Exception as e:
                self.send_json(json.dumps({"now": int(time.time() * 1000), "ac": [], "error": str(e)}).encode(), 502)
            return
        if p in ("/api/transit", "/viewer/api/transit"):
            try:
                self.send_json(cached_get("transit", 8, fetch_transit))
            except Exception as e:
                self.send_json(json.dumps({"now": int(time.time() * 1000), "vehicles": [], "error": str(e)}).encode(), 502)
            return
        if p in ("/api/board", "/viewer/api/board"):
            try:
                raw = cached_get("board", 15, fetch_board)
                qs = urllib.parse.parse_qs(parsed.query)
                trips = set((qs.get("trips", [""])[0]).split(",")) - {""}
                if trips:
                    data = json.loads(raw)
                    data["updates"] = [u for u in data["updates"] if u["trip"] in trips]
                    raw = json.dumps(data).encode()
                self.send_json(raw)
            except Exception as e:
                self.send_json(json.dumps({"now": int(time.time() * 1000), "updates": [], "error": str(e)}).encode(), 502)
            return
        super().do_GET()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8000)
    args = ap.parse_args()
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print(f"Serving Tiny Salt Lake City at http://127.0.0.1:{args.port}/viewer/ (with live /api/* proxies)")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
