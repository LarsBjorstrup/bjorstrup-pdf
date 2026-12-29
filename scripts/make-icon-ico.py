#!/usr/bin/env python3
"""v1.26 (D13): build/icon.png er den ene kilde til Bjorstrup-PDF's ikon.

Programikonet (build/icon.ico til exe, installer, genveje og .pdf-tilknytning) laves ud fra
build/icon.png, og logoet inde i appen (Logo i src/components/Icon.tsx) viser build/icon.png
direkte. Skal ikonet skiftes, fx til en mørkere rød eller en gradient:
  1. erstat build/icon.png (kvadratisk, 1024x1024, RGBA med gennemsigtig baggrund),
  2. kør: python3 scripts/make-icon-ico.py
  3. byg igen.
Hver størrelse i .ico skaleres med Lanczos og gemmes som PNG, præcis som det nuværende ikon.
Når .ico er skrevet, gemmer scriptet sha256 for begge filer i build/icon-manifest.json.
Enhedstesten (tests/unit/logo-d13.test.ts) sammenligner manifestet med filerne i Node, uden Python,
og fejler hvis kun den ene af icon.png og icon.ico er udskiftet.
Kræver Python 3 med Pillow. --check skriver intet, men fejler hvis build/icon.ico ikke passer til
build/icon.png, eller hvis manifestet ikke passer til filerne.
"""
import hashlib
import io
import json
import struct
import sys
from pathlib import Path

from PIL import Image

SIZES = [16, 24, 32, 48, 64, 128, 256]
ROOT = Path(__file__).resolve().parent.parent
PNG = ROOT / "build" / "icon.png"
ICO = ROOT / "build" / "icon.ico"
MANIFEST = ROOT / "build" / "icon-manifest.json"


def sha256(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def manifest_ok() -> bool:
    try:
        m = json.loads(MANIFEST.read_text(encoding="utf-8"))
    except Exception:
        return False
    return m.get("icon.png") == sha256(PNG) and ICO.exists() and m.get("icon.ico") == sha256(ICO)


def build_ico(png: Path) -> bytes:
    src = Image.open(png).convert("RGBA")
    if src.width != src.height:
        sys.exit(f"{png} skal være kvadratisk, er {src.width}x{src.height}")
    blobs = []
    for s in SIZES:
        buf = io.BytesIO()
        src.resize((s, s), Image.LANCZOS).save(buf, format="PNG", optimize=True)
        blobs.append(buf.getvalue())
    header = struct.pack("<HHH", 0, 1, len(SIZES))
    offset = 6 + 16 * len(SIZES)
    entries = b""
    for s, b in zip(SIZES, blobs):
        entries += struct.pack("<BBBBHHII", s % 256, s % 256, 0, 0, 1, 32, len(b), offset)
        offset += len(b)
    return header + entries + b"".join(blobs)


def frames(data: bytes):
    """Returnerer [(bredde, png-bytes)] for en .ico med PNG-poster."""
    _, _, n = struct.unpack("<HHH", data[:6])
    out = []
    for i in range(n):
        w, h, _, _, _, _, size, off = struct.unpack("<BBBBHHII", data[6 + 16 * i : 22 + 16 * i])
        out.append((w or 256, data[off : off + size]))
    return out


def main() -> None:
    data = build_ico(PNG)
    if "--check" in sys.argv:
        current = ICO.read_bytes() if ICO.exists() else b""
        try:
            def pixels(ico: bytes):
                return [(w, Image.open(io.BytesIO(b)).convert("RGBA").size, Image.open(io.BytesIO(b)).convert("RGBA").tobytes()) for w, b in frames(ico)]
            ok = pixels(current) == pixels(data)
        except Exception:
            ok = False
        ok = ok and manifest_ok()
        print("build/icon.ico og build/icon-manifest.json passer til build/icon.png" if ok else "build/icon.ico eller build/icon-manifest.json passer IKKE til build/icon.png; kør scripts/make-icon-ico.py")
        sys.exit(0 if ok else 1)
    ICO.write_bytes(data)
    manifest = {"icon.png": sha256(PNG), "icon.ico": sha256(ICO)}
    MANIFEST.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"skrev {ICO} ({len(data)} bytes) og {MANIFEST} ud fra {PNG}")


if __name__ == "__main__":
    main()
