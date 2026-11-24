"""Build public-domain bare-earth elevation grid (viewer/data/ground.bin + elevation.json)
from USGS 3DEP Terrarium DEM tiles. Zero Google data is read or exported.

Uses the exact gzipped row-delta Uint16 layout read by viewer/js/geo.js so live UTA transit,
KSLC aircraft ground shadows, search results, and station views lift accurately onto Salt Lake
Valley's east bench, Capitol Hill, and foothills.

Usage:
  python pipeline/build_elevation.py              # 256x256 over Salt Lake Valley (~140 m step)
  python pipeline/build_elevation.py --size 384   # finer grid
"""
import argparse
import gzip
import io
import json
import math
import time
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image

from geo import ROOT, load_cam

UA = {"User-Agent": "slc-miniworld-elevation/1.0"}
CACHE = ROOT / "cache" / "dem"
OUT_DIR = ROOT / "viewer" / "data"
DEM_Z = 12  # ~30 m ground sample at 40.7 deg N; compact and covers the whole county in ~9 tiles


def fetch(url: str, tries: int = 4) -> bytes:
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.read()
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(3 * (i + 1))


class TerrariumDem:
    def __init__(self, zoom: int = DEM_Z):
        self.zoom = zoom
        self.tiles: dict[tuple[int, int], np.ndarray] = {}

    def tile(self, x: int, y: int) -> np.ndarray:
        key = (x, y)
        if key not in self.tiles:
            path = CACHE / f"{self.zoom}_{x}_{y}.png"
            if not path.exists():
                path.parent.mkdir(parents=True, exist_ok=True)
                url = f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{self.zoom}/{x}/{y}.png"
                path.write_bytes(fetch(url))
            a = np.asarray(Image.open(io.BytesIO(path.read_bytes())).convert("RGB"), dtype=np.float64)
            self.tiles[key] = a[..., 0] * 256.0 + a[..., 1] + a[..., 2] / 256.0 - 32768.0
        return self.tiles[key]

    def sample_grid(self, lats: np.ndarray, lons: np.ndarray) -> np.ndarray:
        n = 2 ** self.zoom
        fx = (lons + 180.0) / 360.0 * n * 256.0 - 0.5
        fy = (1.0 - np.arcsinh(np.tan(np.radians(lats))) / math.pi) / 2.0 * n * 256.0 - 0.5
        x0 = np.floor(fx).astype(int)
        y0 = np.floor(fy).astype(int)
        tx = fx - x0
        ty = fy - y0

        out = np.empty_like(lats, dtype=np.float64)
        it = np.nditer([x0, y0, tx, ty, out], op_flags=[["readonly"]] * 4 + [["writeonly"]])
        for ix, iy, dx, dy, res in it:
            xi, yi = int(ix), int(iy)
            def px(xx, yy):
                return self.tile(xx // 256, yy // 256)[yy % 256, xx % 256]
            v = ((px(xi, yi) * (1.0 - dx) + px(xi + 1, yi) * dx) * (1.0 - dy)
                 + (px(xi, yi + 1) * (1.0 - dx) + px(xi + 1, yi + 1) * dx) * dy)
            res[...] = v
        return out


def encode_row_delta_u16(grid_u16: np.ndarray) -> bytes:
    """Row-wise int16 delta encoding matching viewer/js/geo.js fetchDeltaGrid."""
    g = grid_u16.astype(np.int32)
    delta = np.empty_like(g, dtype=np.int16)
    delta[:, 0] = g[:, 0].astype(np.int16)
    delta[:, 1:] = ((g[:, 1:] - g[:, :-1]) & 0xFFFF).astype(np.uint16).view(np.int16)
    return gzip.compress(delta.tobytes(), compresslevel=9)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--size", type=int, default=256, help="grid cells per side")
    ap.add_argument("--half-m", type=float, default=18000.0, help="half-extent in ENU metres around anchor")
    ap.add_argument("--zoom", type=int, default=DEM_Z, help="Terrarium zoom level (12 = ~30 m)")
    args = ap.parse_args()

    cam = load_cam()
    lat0 = cam["anchor"]["lat"]
    lon0 = cam["anchor"]["lon"]
    h_ref = cam["h0"] - cam["geoid_offset_m"]  # orthometric height of anchor ground

    w = h = args.size
    e0 = -args.half_m
    n0 = -args.half_m
    res = (2.0 * args.half_m) / w

    es = e0 + (np.arange(w) + 0.5) * res
    ns = n0 + (np.arange(h) + 0.5) * res
    ee, nn = np.meshgrid(es, ns)
    lats = lat0 + nn / 111132.0
    lons = lon0 + ee / (111320.0 * math.cos(math.radians(lat0)))

    dem = TerrariumDem(zoom=args.zoom)
    ortho_m = dem.sample_grid(lats, lons)
    rel_m = ortho_m - h_ref

    scale = 20.0   # 5 cm vertical precision
    offset = 400.0 # covers -400 m .. +2876 m relative to anchor ground
    u16 = np.clip(np.round((rel_m + offset) * scale), 0, 65535).astype(np.uint16)

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    bin_path = OUT_DIR / "ground.bin"
    bin_path.write_bytes(encode_row_delta_u16(u16))

    meta = {
        "v": 1,
        "source": "USGS 3DEP via Mapzen Terrarium DEM tiles (public domain)",
        "ground": {
            "file": "ground.bin",
            "bands": 1,
            "w": w,
            "h": h,
            "e0": e0,
            "n0": n0,
            "res": res,
            "scale": scale,
            "offset": offset,
        },
    }
    meta_path = OUT_DIR / "elevation.json"
    meta_path.write_text(json.dumps(meta, indent=1), encoding="utf-8")
    print(
        f"wrote {bin_path.relative_to(ROOT)} ({bin_path.stat().st_size // 1024} KB) and "
        f"{meta_path.relative_to(ROOT)}: {w}x{h} grid at {res:.1f} m step, "
        f"rel height [{rel_m.min():.1f} m .. +{rel_m.max():.1f} m]"
    )


if __name__ == "__main__":
    main()
