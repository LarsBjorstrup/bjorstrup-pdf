// v1.19: afsnitsredigering – trækker sidens objekter ud, planlægger ombrydning (reflow.ts) og udfører den atomisk.
import { EditWorkerError, type BlockInfo, type Bounds } from "../protocol";
import { buildLines, findBlock, planEdit, restyle, type Block, type FlowObject, type FlowPage, type Glyph, type Plan } from "./reflow";
import type { PdfiumModule } from "./pdfiumModule";

export interface Style {
  font: number;
  fontName: string;
  size: number;
  a: number;
  d: number;
  fill: [number, number, number, number];
  stroke: [number, number, number, number] | null;
  strokeWidth: number | null;
  mode: number;
}

/** Det, PDFium-motoren stiller til rådighed for afsnitsredigeringen. */
export interface PageAccess {
  m: PdfiumModule;
  doc: number;
  pg: number;
  malloc(n: number): number;
  free(p: number): void;
  view(): DataView;
  fontName(h: number): string | undefined;
  readMatrix(h: number): number[] | null;
  readColor(get: (r: number, g: number, b: number, a: number) => number | boolean): [number, number, number, number] | null;
  readFloat(get: (p: number) => number | boolean): number | null;
  bounds(h: number): Bounds | null;
  writeText(h: number, text: string): boolean;
  textOf(h: number, tp: number): string;
  standardFont(name: string): { name: string; fallback: boolean };
  winAnsiMissing(text: string): string[];
}

export interface Model {
  page: FlowPage;
  handles: number[]; // indeks = key = z
  styles: Style[];
  /** Tegn, hver indlejret font beviseligt har på siden. */
  chars: Map<number, Set<string>>;
  origin: [number, number];
}

const familyOf = (name: string): string =>
  name
    .replace(/^[A-Z]{6}\+/, "")
    .replace(/[-,](bold|italic|oblique|regular|semibold|light|medium|it|bd|bi)+(mt|ps)?$/i, "")
    .replace(/(MT|PSMT|PS)$/, "")
    .replace(/[-,](Bold|Italic|BoldItalic|Oblique|Regular)$/i, "")
    .toLowerCase();

function cropBox(a: PageAccess): Bounds {
  const p = a.malloc(16);
  try {
    for (const get of [a.m.FPDFPage_GetCropBox, a.m.FPDFPage_GetMediaBox]) {
      if (get?.call(a.m, a.pg, p, p + 4, p + 8, p + 12)) {
        const v = a.view();
        const b: Bounds = [v.getFloat32(p, true), v.getFloat32(p + 4, true), v.getFloat32(p + 8, true), v.getFloat32(p + 12, true)];
        if (b[2] > b[0] && b[3] > b[1]) return b;
      }
    }
    return [0, 0, a.m.FPDF_GetPageWidthF(a.pg), a.m.FPDF_GetPageHeightF(a.pg)];
  } finally {
    a.free(p);
  }
}

export function extractModel(a: PageAccess): Model {
  const m = a.m;
  const crop = cropBox(a);
  const [ox, oy] = [crop[0], crop[1]];
  const n = Math.max(0, m.FPDFPage_CountObjects(a.pg));
  const handles: number[] = [];
  const indexOf = new Map<number, number>();
  for (let z = 0; z < n; z++) {
    const h = m.FPDFPage_GetObject(a.pg, z);
    handles.push(h);
    indexOf.set(h, z);
  }
  const glyphs = new Map<number, Glyph[]>();
  const lossy = new Set<number>();
  const tp = m.FPDFText_LoadPage(a.pg);
  const buf = a.malloc(48);
  try {
    const count = tp ? m.FPDFText_CountChars(tp) : 0;
    for (let i = 0; i < count; i++) {
      const h = m.FPDFText_GetTextObject(tp, i);
      const key = h ? indexOf.get(h) : undefined;
      if (key === undefined) continue; // genererede mellemrum og tegn i form-objekter
      let code = m.FPDFText_GetUnicode(tp, i);
      // PDFium melder bindestregen ved linjeslut som U+0002.
      if (code === 2 || m.FPDFText_IsHyphen?.(tp, i) === 1) code = 0x2d;
      if (code === 9 || code === 10 || code === 13) continue;
      if (!code || code < 32 || code === 0xfffd || code > 0x10ffff) {
        lossy.add(key);
        continue;
      }
      if (!m.FPDFText_GetCharOrigin(tp, i, buf, buf + 8) || !m.FPDFText_GetCharBox(tp, i, buf + 16, buf + 24, buf + 32, buf + 40)) {
        if (code !== 32 && code !== 160) lossy.add(key);
        continue;
      }
      const v = a.view();
      const x = v.getFloat64(buf, true) - ox;
      const l = v.getFloat64(buf + 16, true) - ox;
      const r = v.getFloat64(buf + 24, true) - ox;
      const ink = Math.max(r, x);
      let adv = ink;
      if (m.FPDFText_GetLooseCharBox?.(tp, i, buf + 16)) {
        const end = a.view().getFloat32(buf + 24, true) - ox;
        if (Number.isFinite(end) && end > x) adv = end;
      }
      let list = glyphs.get(key);
      if (!list) glyphs.set(key, (list = []));
      list.push({ c: String.fromCodePoint(code), x, l: Math.min(l, x), r: ink, a: adv });
    }
  } finally {
    a.free(buf);
    if (tp) m.FPDFText_ClosePage(tp);
  }

  const styles: Style[] = [];
  const styleIds = new Map<string, number>();
  const chars = new Map<number, Set<string>>();
  const objects: FlowObject[] = [];
  for (let z = 0; z < n; z++) {
    const h = handles[z]!;
    const t = m.FPDFPageObj_GetType(h);
    const b = a.bounds(h);
    if (!b) continue;
    const kind: FlowObject["kind"] = t === 1 ? "text" : t === 2 ? "path" : t === 3 ? "image" : "other";
    const o: FlowObject = { key: z, kind, box: [b[0] - ox, b[1] - oy, b[2] - ox, b[3] - oy] };
    if (kind === "text") {
      const mx = a.readMatrix(h);
      const size = a.readFloat((p) => m.FPDFTextObj_GetFontSize(h, p));
      if (!mx || size === null || !(size > 0)) continue;
      const [ma, mb, mc, md, me, mf] = mx as [number, number, number, number, number, number];
      const font = m.FPDFTextObj_GetFont(h);
      const fontName = a.fontName(h) ?? "";
      const mode = m.FPDFTextObj_GetTextRenderMode(h);
      const fill = a.readColor((r, g, bl, al) => m.FPDFPageObj_GetFillColor(h, r, g, bl, al)) ?? [0, 0, 0, 255];
      const stroke = a.readColor((r, g, bl, al) => m.FPDFPageObj_GetStrokeColor(h, r, g, bl, al));
      const strokeWidth = a.readFloat((p) => m.FPDFPageObj_GetStrokeWidth(h, p));
      const key = [font, size.toFixed(2), ma.toFixed(3), md.toFixed(3), fill.join(), mode].join("|");
      let style = styleIds.get(key);
      if (style === undefined) {
        style = styles.push({ font, fontName, size, a: ma, d: md, fill, stroke, strokeWidth, mode }) - 1;
        styleIds.set(key, style);
      }
      const gl = (glyphs.get(z) ?? []).sort((p, q) => p.x - q.x);
      let set = chars.get(font);
      if (!set) chars.set(font, (set = new Set()));
      for (let i = 0; i < gl.length; i++) {
        // Ligaturer (samme origo for flere tegn) beviser ikke, at tegnene findes enkeltvis.
        const lig = (i > 0 && Math.abs(gl[i]!.x - gl[i - 1]!.x) < 0.01) || (i + 1 < gl.length && Math.abs(gl[i + 1]!.x - gl[i]!.x) < 0.01);
        if (!lig) set.add(gl[i]!.c);
      }
      o.upright = ma > 0 && md > 0 && Math.abs(mb) < 1e-3 * ma && Math.abs(mc) < 1e-3 * md;
      o.invisible = mode === 3 || mode === 7;
      o.x = me - ox;
      o.baseline = mf - oy;
      o.size = size * Math.abs(md);
      o.style = style;
      o.family = familyOf(fontName);
      o.fontClass = a.standardFont(fontName).name.split("-")[0]!.toLowerCase();
      o.lossy = lossy.has(z);
      o.glyphs = gl;
    }
    objects.push(o);
  }
  return { page: { width: crop[2] - ox, height: crop[3] - oy, objects }, handles, styles, chars, origin: [ox, oy] };
}

export function blockOfKey(a: PageAccess, model: Model, key: number): Block | null {
  if (a.m.FPDFPage_GetRotation(a.pg) !== 0) return null;
  return findBlock(model.page, key);
}

export function blockInfo(model: Model, block: Block): BlockInfo {
  const first = model.page.objects.find((o) => o.key === block.lines[0]!.keys[0])!;
  const st = model.styles[first.style!]!;
  const [ox, oy] = model.origin;
  const top = block.lines[0]!.baseline + block.size * 0.8;
  const bottom = block.lines[block.lines.length - 1]!.baseline - block.size * 0.25;
  return {
    text: block.text,
    box: [block.left + ox, bottom + oy, block.right + ox, top + oy],
    baseline: block.lines[0]!.baseline + oy,
    leading: block.leading,
    size: block.size,
    fontName: st.fontName,
    color: [st.fill[0], st.fill[1], st.fill[2]],
    align: block.align,
    firstIndent: block.firstIndent,
    lines: block.lines.map((l) => ({ text: l.text, width: l.right - l.left })),
  };
}

type FontChoice = { original: true; marker: string } | { original: false; name: string; marker: string; fallback: boolean };

export interface Built {
  plan: Plan;
  /** Nye, endnu ikke indsatte tekstobjekter. */
  handles: number[];
  usedFallbackFont: boolean;
  /** Hele afsnittet kunne ikke være der med standardskriften; kun de nødvendige linjer har fået den. */
  mixedFont?: boolean;
}

/** Planlægger og bygger de nye objekter. `forceStandard` indeholder stilarter, der ikke kunne skrives med originalfonten. */
export function build(a: PageAccess, model: Model, block: Block, text: string, forceStandard: Set<number>): Built & { styleOf: number[] } {
  const m = a.m;
  const next = restyle(block, text).styles;
  let uniform = false;
  const choices = new Map<number, FontChoice>();
  const choose = (s: number): FontChoice => {
    let c = choices.get(s);
    if (c) return c;
    const st = model.styles[s]!;
    const set = model.chars.get(st.font) ?? new Set<string>();
    const needed = new Set<string>();
    // Alle tegn, stilen kan komme til at skrive: dens egne i afsnittet før og efter rettelsen.
    for (let i = 0; i < block.text.length; i++) if (block.styles[i] === s) needed.add(block.text[i]!);
    for (let i = 0; i < text.length; i++) if (next[i] === s && text[i] !== "\n") needed.add(text[i]!);
    const marker = [...set].find((ch) => ch.trim() !== "");
    const ok = !uniform && !forceStandard.has(s) && !!m.FPDFPageObj_CreateTextObj && !!marker && [...needed].every((ch) => ch.trim() === "" || set.has(ch));
    if (ok) c = { original: true, marker: marker! };
    else {
      const f = a.standardFont(st.fontName);
      c = { original: false, name: f.name, marker: "x", fallback: f.fallback };
    }
    choices.set(s, c);
    return c;
  };
  const create = (s: number): number => {
    const st = model.styles[s]!;
    const c = choose(s);
    const h = c.original ? m.FPDFPageObj_CreateTextObj!(a.doc, st.font, st.size) : m.FPDFPageObj_NewTextObj(a.doc, c.name, st.size);
    if (!h) throw new EditWorkerError("internal", "Kunne ikke oprette tekstobjekt.");
    return h;
  };
  const cache = new Map<string, number>();
  const probes = new Map<number, { h: number; base: number }>();
  const right = (h: number, s: string): number => {
    if (!a.writeText(h, s)) throw new EditWorkerError("internal", "FPDFText_SetText failed");
    return a.bounds(h)?.[2] ?? 0;
  };
  const advance = (ch: string, s: number): number => {
    const key = s + ":" + ch;
    let w = cache.get(key);
    if (w !== undefined) return w;
    const st = model.styles[s]!;
    const c = choose(s);
    if (ch === " " && c.original && !model.chars.get(st.font)?.has(" ")) w = st.size * 0.27 * st.a;
    else {
      let p = probes.get(s);
      if (!p) {
        const h = create(s);
        probes.set(s, (p = { h, base: right(h, c.marker) }));
      }
      w = Math.max(0, right(p.h, ch + c.marker) - p.base) * st.a;
    }
    cache.set(key, w);
    return w;
  };
  const measure = (s: string, style: number): number => {
    let w = 0;
    for (const ch of s) w += advance(ch, style);
    return w;
  };

  // Skifter en del af afsnittet til en anden skrift, skrives hele afsnittet om med standardskrift,
  // så skrift og linjeafstand er ens. Kan hele teksten ikke vises med den, røres kun de nødvendige linjer.
  const replaced = [...new Set(next)].some((s) => {
    const c = choose(s);
    return !c.original && c.name !== model.styles[s]!.fontName;
  });
  if (replaced && a.winAnsiMissing(text.replace(/\n/g, "")).length === 0) {
    uniform = true;
    choices.clear();
  }

  const handles: number[] = [];
  const styleOf: number[] = [];
  let done = false;
  try {
    let plan = planEdit(model.page, block, text, measure, uniform);
    let mixedFont = false;
    if (uniform && !plan.ok) {
      // Standardskriften fylder mere (celle, bundmargen, streger): prøv som før med kun de nødvendige linjer.
      uniform = false;
      choices.clear();
      cache.clear();
      for (const p of probes.values()) m.FPDFPageObj_Destroy(p.h);
      probes.clear();
      const partial = planEdit(model.page, block, text, measure);
      if (partial.ok) {
        plan = partial;
        mixedFont = true;
      }
    }
    let usedFallbackFont = false;
    if (plan.ok) {
      const [ox, oy] = model.origin;
      for (const p of plan.add) {
        const st = model.styles[p.style]!;
        const c = choose(p.style);
        if (!c.original) {
          const bad = a.winAnsiMissing(p.text);
          if (bad.length > 0) {
            throw new EditWorkerError("invalid_text", "Skrifttypen kan ikke vise disse tegn: " + bad.slice(0, 6).join(" "));
          }
          usedFallbackFont ||= c.fallback;
        }
        // Uden mellemrumstegn i originalfonten placeres ordene hver for sig.
        const split = c.original && !model.chars.get(st.font)?.has(" ");
        const parts: { t: string; dx: number }[] = [];
        if (split) {
          let pos = 0;
          for (const word of p.text.split(" ")) {
            if (word) parts.push({ t: word, dx: pos });
            pos += measure(word + " ", p.style);
          }
        } else parts.push({ t: p.text, dx: 0 });
        for (const part of parts) {
          const h = create(p.style);
          handles.push(h);
          styleOf.push(p.style);
          if (!a.writeText(h, part.t)) throw new EditWorkerError("internal", "FPDFText_SetText failed");
          setMatrix(a, h, [st.a, 0, 0, st.d, p.x + part.dx + ox, p.baseline + oy]);
          m.FPDFPageObj_SetFillColor(h, ...st.fill);
          if (st.stroke) m.FPDFPageObj_SetStrokeColor(h, ...st.stroke);
          if (st.strokeWidth !== null && st.strokeWidth > 0) m.FPDFPageObj_SetStrokeWidth(h, st.strokeWidth);
          if (st.mode > 0) m.FPDFTextObj_SetTextRenderMode?.(h, st.mode);
        }
      }
    }
    done = true;
    return { plan, handles, styleOf, usedFallbackFont, ...(mixedFont ? { mixedFont } : {}) };
  } finally {
    for (const p of probes.values()) m.FPDFPageObj_Destroy(p.h);
    if (!done) for (const h of handles) m.FPDFPageObj_Destroy(h);
  }
}

function setMatrix(a: PageAccess, h: number, mx: number[]): void {
  const p = a.malloc(24);
  try {
    const v = a.view();
    mx.forEach((n, i) => v.setFloat32(p + 4 * i, n, true));
    if (!a.m.FPDFPageObj_SetMatrix(h, p)) throw new EditWorkerError("internal", "FPDFPageObj_SetMatrix failed");
  } finally {
    a.free(p);
  }
}

export { buildLines };
