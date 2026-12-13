// Genererer testkorpus til Bjorstrup-PDF trin 0 (egne filer, ingen fremmed licens).
import fs from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
const out = (n, b) => fs.writeFileSync(new URL('./' + n, import.meta.url), b);
const jpg = new Uint8Array(fs.readFileSync(new URL('./billede.jpg', import.meta.url)));
const png = new Uint8Array(fs.readFileSync(new URL('./billede.png', import.meta.url)));

// 01: almindelig tekst, standardfont (ikke indlejret)
{ const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
  const p = d.addPage([595, 842]);
  ['Bjorstrup-PDF testfil 01: almindelig tekst', 'Linje to med almindelig tekst.', 'Linje tre: Rediger mig.', 'Sidste linje.']
    .forEach((t, i) => p.drawText(t, { x: 72, y: 760 - i * 24, size: 14, font: f }));
  out('01-almindelig-tekst.pdf', await d.save({ useObjectStreams: false })); }

// 02: delvis font (subset) af DejaVuSans
{ const d = await PDFDocument.create(); d.registerFontkit(fontkit);
  const f = await d.embedFont(fs.readFileSync('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'), { subset: true });
  const p = d.addPage([595, 842]);
  ['Testfil 02: delvis font (subset)', 'Kun disse tegn findes: abc ABC', 'Rediger mig ved at skrive æøå'].forEach((t, i) =>
    p.drawText(t, { x: 72, y: 760 - i * 24, size: 14, font: f }));
  out('02-subset-font.pdf', await d.save({ useObjectStreams: false })); }

// 06: billeder og vektorfigurer
{ const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
  const p = d.addPage([595, 842]);
  p.drawText('Testfil 06: billeder og vektorfigurer', { x: 72, y: 780, size: 14, font: f });
  const j = await d.embedJpg(jpg); const g = await d.embedPng(png);
  p.drawImage(j, { x: 72, y: 560, width: 200, height: 150 });
  p.drawImage(g, { x: 320, y: 560, width: 150, height: 150 });
  p.drawRectangle({ x: 72, y: 380, width: 180, height: 100, color: rgb(0.2, 0.4, 0.8), borderColor: rgb(0,0,0), borderWidth: 2 });
  p.drawCircle({ x: 400, y: 430, size: 50, color: rgb(0.9, 0.3, 0.2) });
  p.drawLine({ start: { x: 72, y: 330 }, end: { x: 520, y: 300 }, thickness: 3, color: rgb(0,0.6,0) });
  p.drawSvgPath('M 0 0 L 60 0 L 30 -50 Z', { x: 260, y: 250, color: rgb(0.5,0,0.5) });
  out('06-billeder-figurer.pdf', await d.save({ useObjectStreams: false })); }

// 07: stor fil til tidsmåling (60 sider, tekst + billede)
{ const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica); const j = await d.embedJpg(jpg);
  for (let s = 1; s <= 60; s++) { const p = d.addPage([595, 842]);
    for (let i = 0; i < 40; i++) p.drawText('Side ' + s + ' linje ' + i + ' Lorem ipsum dolor sit amet consectetur', { x: 50, y: 800 - i * 18, size: 10, font: f });
    p.drawImage(j, { x: 380, y: 60, width: 160, height: 120 }); }
  out('07-stor-60-sider.pdf', await d.save()); }
console.log('ok');
