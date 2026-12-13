# Trin 0: PDFium-prototype (Bjorstrup-PDF)

Prototype til fuld PDF-redigering med @embedpdf/pdfium (PDFium som wasm). Den er ikke en del af appen endnu. Se rapporten «Bjorstrup-PDF trin 0 rapport v1.0.md».

## Kør
1. `npm install` (installerer @embedpdf/pdfium, pdf-lib, @pdf-lib/fontkit og pdfjs-dist)
2. `python3 -m venv .venv && .venv/bin/pip install pyhanko pikepdf pillow` (kræver også LibreOffice og poppler-utils)
3. Lav korpus: `.venv/bin/python korpus/gen-korpus.py && node korpus/gen-korpus.mjs && STEP=rest .venv/bin/python korpus/gen-korpus.py`
4. Kør alt: `./koer-alle.sh`. Tjek resultatet med `.venv/bin/python tjek.py ud/*.pdf`. Mål samspillet med `node maaling.mjs`.

Enkeltkommandoer:
- `node proto.mjs list fil.pdf [--password x]`
- `node proto.mjs edit fil.pdf ud/prefix [--find tekst] [--replace ny]`
- `node proto.mjs undo-test fil.pdf`

Afprøvet på boksen 13.12.2026 med Node 24 og @embedpdf/pdfium 2.15.1. Testcertifikatet til den signerede fil laves lokalt og ligger ikke i repoet.
