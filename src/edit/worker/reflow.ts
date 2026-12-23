// v1.19: ren layoutlogik for afsnitsredigering – linjer, afsnit, ombrydning og skub. Ingen PDFium her.
// PDF-koordinater: punkter, origo nederst til venstre, y opad.

export type Box = [left: number, bottom: number, right: number, top: number];
/** x = tegnets origo, l/r = blækkassen, a = hvor næste tegn begynder ifølge skriftens tegnbredde. */
export interface Glyph { c: string; x: number; l: number; r: number; a?: number }
export interface FlowObject {
  key: number;
  kind: "text" | "path" | "image" | "other";
  box: Box;
  upright?: boolean;
  invisible?: boolean;
  x?: number;
  baseline?: number;
  size?: number;
  style?: number;
  family?: string;
  /** Standard-14-klassen for skrifttypen (helvetica/times/courier). */
  fontClass?: string;
  /** Har tegn uden Unicode, som ville gå tabt, hvis objektet skrives om. */
  lossy?: boolean;
  glyphs?: Glyph[];
}
export interface FlowPage { width: number; height: number; objects: FlowObject[] }
export interface Line {
  keys: number[];
  baseline: number;
  left: number;
  right: number;
  size: number;
  text: string;
  /** Én stil pr. UTF-16-enhed i text. */
  styles: number[];
  family: string;
  fontClass?: string;
  /** Under- og gennemstregninger (stier), der hører til linjen. */
  deco?: number[];
  box: Box;
  /** Punktopstilling: her begynder selve teksten (hængende indryk). */
  textLeft?: number;
  /** Linjen står efter et punkttegn i et særskilt objekt. */
  bulleted?: boolean;
}
export interface Block {
  lines: Line[];
  keys: number[];
  text: string;
  styles: number[];
  left: number;
  /** Ombrydningskant. */
  right: number;
  firstIndent: number;
  leading: number;
  align: "left" | "justify" | "center" | "right";
  size: number;
  box: Box;
  /** hard[i]: linje i slutter med et fast linjeskift. */
  hard: boolean[];
}
export type Measure = (text: string, style: number) => number;
export interface Placement { text: string; style: number; x: number; baseline: number }
export interface Plan {
  ok: boolean;
  reason?: "overflow-bottom" | "cell-full" | "decorated";
  /** Understregning bliver, hvor den er (enkeltlinje). */
  decorKept?: boolean;
  overflowPt?: number;
  remove: number[];
  add: Placement[];
  move: { key: number; dy: number }[];
  lines: string[];
  lineDelta: number;
}

const BULLET = /^\s*([•‣◦▪●·*]|[-–—](?=\s)|\d{1,3}[.)](?=\s)|[a-zæøåA-ZÆØÅ][)](?=\s))/u;

const overlapX = (a: Box, b: Box): number => Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
/** Mindste afstand (andel af skriftstørrelsen) mellem et tegns bredde og næste tegn, der tæller som mellemrum. */
const WORD_GAP = 0.15;
/** Forkortelser, hvor punktummet ikke slutter sætningen («pr.» / «1. januar»). */
const OPEN_ABBREVIATION = /(^|[\s(])(pr|d|ca|nr|kl|jf|bl\.a|f\.eks|fx|inkl|ekskl)\.$/i;
/** «1. januar» er en dato, ikke et punkttegn – også når justeringen har sat «1.» i sit eget objekt. */
const MONTH = /^\s*(januar|februar|marts|april|maj|juni|juli|august|september|oktober|november|december)(?![\p{L}])/u;
const MARKER_ONLY = /^\s*([•‣◦▪●·*\-–—]|\d{1,3}[.)]|[a-zæøåA-ZÆØÅ][)])\s*$/u;

/** Vandret overlap – også for meget smalle glyffer (l, i, mellemrum uden bredde). */
const hOverlap = (a: Box, b: Box): boolean => {
  const narrow = Math.min(a[2] - a[0], b[2] - b[0]);
  if (narrow <= 0.01) {
    const [thin, wide] = a[2] - a[0] <= b[2] - b[0] ? [a, b] : [b, a];
    return thin[0] >= wide[0] - 0.5 && thin[0] <= wide[2] + 0.5;
  }
  return overlapX(a, b) > Math.min(1, 0.5 * narrow);
};

const union = (a: Box, b: Box): Box => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];

interface Piece { key: number; x: number; end: number; baseline: number; size: number; style: number; family: string; fontClass?: string; glyphs: Glyph[]; box: Box }

function pieces(page: FlowPage): Piece[] {
  const out: Piece[] = [];
  for (const o of page.objects) {
    if (o.kind !== "text" || !o.upright || o.invisible || !o.glyphs?.length || !(o.size! > 0)) continue;
    const ink = o.glyphs.filter((g) => g.c.trim() !== "");
    if (ink.length === 0) continue;
    // Tabelceller skrevet i ét objekt (stor kerning/tabulator) må ikke smeltes sammen: rør ikke objektet som afsnit.
    const cells = ink.some(
      (g, i) => i > 0 && g.l - ink[i - 1]!.r > 1.15 * o.size! && !MARKER_ONLY.test(ink.slice(0, i).map((q) => q.c).join("")),
    );
    if (cells) continue;
    out.push({
      key: o.key,
      x: ink[0]!.x,
      end: Math.max(...ink.map((g) => g.r)),
      baseline: o.baseline!,
      size: o.size!,
      style: o.style!,
      family: o.family ?? "",
      fontClass: o.fontClass,
      glyphs: o.glyphs,
      box: o.box,
    });
  }
  return out;
}

function makeLine(ps: Piece[]): Line {
  const glyphs = ps.flatMap((p) => p.glyphs.map((g) => ({ g, style: p.style, size: p.size }))).sort((a, b) => a.g.x - b.g.x);
  let text = "";
  const styles: number[] = [];
  // Mellemrum udledes af tegnbredden, ikke af blækket: «1» i Helvetica har meget luft omkring sig.
  let prevEnd: number | null = null;
  let prevStyle = glyphs[0]?.style ?? 0;
  const push = (s: string, style: number): void => {
    text += s;
    for (let i = 0; i < s.length; i++) styles.push(style);
  };
  for (const { g, style, size } of glyphs) {
    const space = g.c.trim() === "";
    if (space) {
      if (text && !text.endsWith(" ")) push(" ", prevStyle);
      prevEnd = null;
      continue;
    }
    if (prevEnd !== null && g.x - prevEnd > WORD_GAP * size && !text.endsWith(" ")) push(" ", prevStyle);
    push(g.c, style);
    prevEnd = g.a ?? g.r;
    prevStyle = style;
  }
  while (text.endsWith(" ")) {
    text = text.slice(0, -1);
    styles.pop();
  }
  // Linjens skrifttype er den, der fylder mest.
  const count = new Map<string, number>();
  for (const p of ps) count.set(p.family, (count.get(p.family) ?? 0) + p.glyphs.length);
  const family = [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
  const main = [...ps].sort((a, b) => b.glyphs.length - a.glyphs.length)[0]!;
  // Venstrekant for teksten efter et punkttegn i samme objekt.
  let textLeft: number | undefined;
  const marker = BULLET.exec(text);
  if (marker) {
    let skip = marker[0].replace(/\s/g, "").length;
    for (const { g } of glyphs) {
      if (g.c.trim() === "") continue;
      if (skip-- <= 0) {
        textLeft = g.x;
        break;
      }
    }
  }
  return {
    textLeft,
    keys: ps.map((p) => p.key),
    baseline: main.baseline,
    left: Math.min(...ps.map((p) => p.x)),
    right: Math.max(...ps.map((p) => p.end)),
    size: main.size,
    text,
    styles,
    family,
    fontClass: main.fontClass,
    box: ps.map((p) => p.box).reduce(union),
  };
}

/** Samler tekststumper til linjer. Store mellemrum (spaltemellemrum, tabelceller) deler linjen. */
export function buildLines(page: FlowPage): Line[] {
  const ps = pieces(page).sort((a, b) => b.baseline - a.baseline || a.x - b.x);
  const rows: Piece[][] = [];
  for (const p of ps) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(row[0]!.baseline - p.baseline) <= 0.3 * Math.min(row[0]!.size, p.size)) row.push(p);
    else rows.push([p]);
  }
  const rules = page.objects.filter((o) => o.kind === "path" && o.box[2] - o.box[0] <= 2 && o.box[3] - o.box[1] > 6);
  const lines: Line[] = [];
  const byKey = new Map(ps.map((p) => [p.key, p]));
  const row = (l: Line): Piece[] => l.keys.map((k) => byKey.get(k)!);
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x);
    let run: Piece[] = [];
    let end = 0;
    for (const p of row) {
      const size = Math.max(p.size, run[run.length - 1]?.size ?? p.size);
      const gap = p.x - end;
      const ruled = run.length > 0 && rules.some((r) => r.box[0] >= end - 1 && r.box[2] <= p.x + 1 && r.box[1] <= p.baseline && r.box[3] >= p.baseline);
      if (run.length > 0 && (gap > 1.15 * size || ruled)) {
        lines.push(makeLine(run));
        run = [];
      }
      run.push(p);
      end = run.length === 1 ? p.end : Math.max(end, p.end);
    }
    if (run.length) lines.push(makeLine(run));
  }
  // Et punkttegn i sit eget objekt er ikke en del af afsnittets tekst (det bliver stående).
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const parts = row(l);
    let cut = 0;
    let marker = "";
    for (let n = 0; n < parts.length - 1; n++) {
      marker += parts[n]!.glyphs.map((g) => g.c).join("");
      const next = parts[n + 1]!;
      const date = /^\s*\d{1,2}\.\s*$/.test(marker) && MONTH.test(parts.slice(n + 1).flatMap((p) => p.glyphs.map((g) => g.c)).join(""));
      if (!date && MARKER_ONLY.test(marker) && next.x - parts[n]!.end > 0.25 * l.size) {
        cut = n + 1;
        break;
      }
      if (marker.trim().length > 4) break;
    }
    if (cut > 0) lines[i] = { ...makeLine(parts.slice(cut)), bulleted: true, textLeft: undefined };
  }
  return lines.filter((l) => l.text.length > 0);
}

/** Nærmeste linje lige under (dir=-1) eller over (dir=1) i samme spalte. */
function neighbour(lines: Line[], l: Line, dir: 1 | -1): Line | null {
  let best: Line | null = null;
  for (const o of lines) {
    const d = (o.baseline - l.baseline) * dir;
    if (d <= 0.5 * l.size || d > 2.2 * l.size) continue;
    if (overlapX(o.box, l.box) <= 0) continue;
    if (!best || d < (best.baseline - l.baseline) * dir) best = o;
  }
  return best;
}

/** Hører lower til samme afsnit som upper? */
function continues(upper: Line, lower: Line, members: Line[], lines: Line[]): boolean {
  const size = upper.size;
  const gap = upper.baseline - lower.baseline;
  if (Math.abs(lower.size - size) > 0.1 * size) return false;
  // En standardskrift, sat ind ved en tidligere rettelse, hører sammen med originalen i samme klasse.
  const std = (f: string): boolean => /^(helvetica|times|courier)/.test(f);
  if (lower.family !== upper.family && !((std(lower.family) || std(upper.family)) && lower.fontClass === upper.fontClass)) return false;
  if (gap < 0.8 * size || gap > 1.9 * size) return false;
  if (members.length > 1) {
    const lead = (members[0]!.baseline - members[members.length - 1]!.baseline) / (members.length - 1);
    if (Math.abs(gap - lead) > 0.15 * lead) return false;
  }
  if (lower.bulleted) return false;
  if (BULLET.test(lower.text)) {
    // «24. december» og «– og så» midt i en sætning er ikke en punktopstilling.
    const inSentence =
      /^\s*(\d{1,3}\.|[-–—])\s+\p{Ll}/u.test(lower.text) &&
      (!/[.!?:;]$/.test(upper.text) || OPEN_ABBREVIATION.test(upper.text)) &&
      Math.abs(upper.left - lower.left) <= 0.6 * size &&
      !BULLET.test((members[0] ?? upper).text);
    // Følger der endnu en punktlinje, er det en liste (fx efter en indledning uden kolon).
    const next = neighbour(lines, lower, -1);
    const list = !!next && BULLET.test(next.text) && Math.abs(next.left - lower.left) <= 0.6 * size;
    if (!inSentence || list) return false;
  }
  // Venstrekant: flugter, førstelinjeindryk (upper er første linje) eller hængende indryk efter punkttegn.
  const dx = upper.left - lower.left;
  const aligned = Math.abs(dx) <= 0.6 * size;
  const first = members.length <= 1 || members[0] === upper;
  const indent = first && dx > 0 && dx <= 4 * size;
  const hanging = first && dx < 0 && -dx <= 4 * size && BULLET.test(upper.text);
  const centred = Math.abs((upper.left + upper.right) / 2 - (lower.left + lower.right) / 2) <= 0.5 * size;
  const flushRight = Math.abs(upper.right - lower.right) <= 0.2 * size;
  if (!aligned && !indent && !hanging && !centred && !flushRight) return false;
  // Anden stil på hele linjen (fed mellemrubrik over brødtekst).
  const only = (l: Line): number | null => (l.styles.every((s) => s === l.styles[0]) ? l.styles[0]! : null);
  const us = only(upper);
  const ls = only(lower);
  if (us !== null && ls !== null && us !== ls && upper.right - upper.left < 0.8 * (lower.right - lower.left)) return false;
  // Kort linje + sætningsslut + stor begyndelsesbogstav = nyt afsnit.
  const width = Math.max(upper.right, lower.right, ...members.map((l) => l.right));
  if (/[.!?:]["»”')\]]?$/.test(upper.text) && /^[\p{Lu}\d"»“]/u.test(lower.text) && upper.right < width - 0.22 * (width - lower.left)) return false;
  // Tabelrækker: korte linjer med naboer i andre spalter på samme grundlinje bindes ikke sammen.
  const sibling = (l: Line): boolean => lines.some((o) => o !== l && Math.abs(o.baseline - l.baseline) < 0.3 * size && overlapX(o.box, l.box) <= 0);
  if (sibling(upper) && sibling(lower) && upper.right - upper.left < 12 * size && lower.right - lower.left < 12 * size) return false;
  return true;
}

function rightEdge(page: FlowPage, line: Line, lines: Line[]): number {
  const margin = Math.max(36, Math.min(line.left, 90));
  let column = 0;
  for (const o of lines) if (o !== line && Math.abs(o.left - line.left) <= line.size) column = Math.max(column, o.right);
  // Findes der en spalte til højre, holdes linjen i egen spaltebredde; ellers må den gå til højre margen.
  const twoColumns = lines.some((o) => o !== line && o.left >= Math.max(line.right, column) - 1 && o.right - o.left > 8 * o.size);
  let edge = twoColumns && column > line.right ? column : Math.max(column, line.right, page.width - margin);
  for (const o of page.objects) {
    if (line.keys.includes(o.key)) continue;
    const b = o.box;
    if (b[3] <= line.box[1] + 1 || b[1] >= line.box[3] - 1) continue;
    if (b[0] >= line.right - 0.5) edge = Math.min(edge, b[0] - 3);
    else if (o.kind === "path" && b[0] <= line.left && b[2] >= line.right && b[2] - b[0] < 0.95 * page.width) edge = Math.min(edge, b[2] - 2);
  }
  return Math.max(edge, line.right);
}

export function findBlock(page: FlowPage, key: number, lines: Line[] = buildLines(page)): Block | null {
  const hit = lines.find((l) => l.keys.includes(key));
  if (!hit) return null;
  const members: Line[] = [hit];
  // Opad til afsnittets start, derefter nedad.
  let top = hit;
  for (;;) {
    const up = neighbour(lines, top, 1);
    if (!up || neighbour(lines, up, -1) !== top || !continues(up, top, [up, ...members].slice(0, members.length + 1), lines)) break;
    members.unshift(up);
    top = up;
  }
  let bottom = hit;
  for (;;) {
    const down = neighbour(lines, bottom, -1);
    if (!down || !continues(bottom, down, members, lines)) break;
    members.push(down);
    bottom = down;
  }

  const first = members[0]!;
  const size = first.size;
  // Under- og gennemstregninger: tynde stier inden for linjens bredde tæt på grundlinjen.
  for (const l of members) {
    l.deco = page.objects
      .filter(
        (o) =>
          o.kind === "path" &&
          o.box[3] - o.box[1] <= 0.15 * l.size &&
          overlapX(o.box, l.box) > 1 &&
          o.box[0] >= l.left - 2 &&
          o.box[2] <= l.right + 2 &&
          o.box[1] >= l.baseline - 0.35 * l.size &&
          o.box[3] <= l.baseline + 0.6 * l.size,
      )
      .map((o) => o.key);
  }
  const rest = members.slice(1);
  const left = rest.length ? Math.min(...rest.map((l) => l.left)) : (first.textLeft ?? first.left);
  const single = members.length === 1;
  let align: Block["align"] = "left";
  const mid = (l: Line): number => (l.left + l.right) / 2;
  const spread = (f: (l: Line) => number, ls: Line[]): number => Math.max(...ls.map(f)) - Math.min(...ls.map(f));
  if (single) {
    if (Math.abs(mid(first) - page.width / 2) < 3 && first.left > 90) align = "center";
    else if (first.left > page.width * 0.55 && lines.some((o) => o !== first && Math.abs(o.right - first.right) < 1)) align = "right";
  } else if (spread((l) => l.left, members) > size && spread(mid, members) < 2) align = "center";
  else if (spread((l) => l.left, members) > 4 * size && spread((l) => l.right, members) < 1.5) align = "right";
  else if (members.length > 2 && spread((l) => l.right, members.slice(0, -1)) < 1.2) align = "justify";

  const right = single ? rightEdge(page, first, lines) : Math.max(...members.map((l) => l.right));
  const leading = single ? 1.2 * size : (first.baseline - members[members.length - 1]!.baseline) / (members.length - 1);
  // Faste linjeskift: næste linjes første ord kunne sagtens have stået på linjen før.
  const hard = members.map((l, i) => {
    const next = members[i + 1];
    if (!next || align === "center" || align === "right") return !!next && align !== "left";
    const avg = (l.right - l.left) / Math.max(1, l.text.length);
    const word = next.text.split(" ")[0]!;
    return l.right + avg * (word.length + 1) * 1.15 < right - 0.5 * size;
  });
  let text = "";
  const styles: number[] = [];
  members.forEach((l, i) => {
    if (i > 0) {
      const prev = members[i - 1]!;
      // Orddeling ved linjeskift samles igen (ikke «ind- og udgang»).
      if (!hard[i - 1] && /[\p{L}\p{N}]-$/u.test(text) && /^\p{L}/u.test(l.text) && !/^(og|eller)\b/.test(l.text)) {
        // Korte forled («e-mail», «it-afdeling») og «PDF-fil» beholder bindestregen.
        if (/\p{Ll}-$/u.test(text) && /^\p{Ll}/u.test(l.text) && !/(^|\s)(\p{Ll}|it|tv|pc|cd|wc|sms|usb|dvd)-$/u.test(text)) {
          text = text.slice(0, -1);
          styles.pop();
        }
      } else {
        text += hard[i - 1] ? "\n" : " ";
        styles.push(prev.styles[prev.styles.length - 1] ?? 0);
      }
    }
    text += l.text;
    styles.push(...l.styles);
  });
  return {
    lines: members,
    keys: members.flatMap((l) => l.keys),
    text,
    styles,
    left,
    right,
    firstIndent: first.left - left,
    leading,
    align,
    size,
    box: members.map((l) => l.box).reduce(union),
    hard,
  };
}

interface Out { start: number; end: number; hardEnd: boolean }

/** Grådig ombrydning; bevarer alle tegn undtagen de mellemrum, der bliver til linjeskift. */
function wrap(text: string, styles: number[], from: number, widthOf: (row: number) => number, measure: Measure): Out[] {
  const width = (a: number, b: number): number => {
    let w = 0;
    let i = a;
    while (i < b) {
      let j = i + 1;
      while (j < b && styles[j] === styles[i]) j++;
      w += measure(text.slice(i, j), styles[i]!);
      i = j;
    }
    return w;
  };
  const out: Out[] = [];
  let pos = from;
  for (;;) {
    const nl = text.indexOf("\n", pos);
    const paraEnd = nl < 0 ? text.length : nl;
    do {
      const max = widthOf(out.length) + 0.6;
      let end = pos;
      let probe = pos;
      while (probe < paraEnd) {
        let next = probe;
        while (next < paraEnd && text[next] === " ") next++;
        while (next < paraEnd && text[next] !== " ") next++;
        if (width(pos, next) > max) break;
        probe = end = next;
      }
      if (end === pos && pos < paraEnd) {
        // Ét ord bredere end linjen: del det mellem tegn.
        end = pos;
        while (end < paraEnd) {
          const step = text.codePointAt(end)! > 0xffff ? 2 : 1;
          if (end > pos && width(pos, end + step) > max) break;
          end += step;
        }
      }
      let next = end;
      while (next < paraEnd && text[next] === " ") next++;
      out.push({ start: pos, end, hardEnd: next >= paraEnd });
      pos = next;
    } while (pos < paraEnd);
    if (nl < 0) return out;
    pos = nl + 1;
  }
}

const EMPTY = (): Plan => ({ ok: true, remove: [], add: [], move: [], lines: [], lineDelta: 0 });

/** Stil pr. tegn i den nye tekst: uændret begyndelse/slutning beholder deres; indsat tekst arver stilen foran. */
export function restyle(block: Block, newText: string): { styles: number[]; pre: number; suf: number } {
  const old = block.text;
  let pre = 0;
  while (pre < old.length && pre < newText.length && old[pre] === newText[pre]) pre++;
  let suf = 0;
  while (suf < old.length - pre && suf < newText.length - pre && old[old.length - 1 - suf] === newText[newText.length - 1 - suf]) suf++;
  const fill = block.styles[pre > 0 ? pre - 1 : 0] ?? 0;
  const inherit = pre > 0 ? fill : (block.styles[0] ?? 0);
  const styles = [
    ...block.styles.slice(0, pre),
    ...new Array<number>(newText.length - pre - suf).fill(inherit),
    ...block.styles.slice(old.length - suf),
  ];
  return { styles, pre, suf };
}

/** `full`: hele afsnittet skrives om (ensartet skrift), også de linjer, hvis tekst er uændret. */
export function planEdit(page: FlowPage, block: Block, newText: string, measure: Measure, full = false): Plan {
  const old = block.text;
  if (newText === old) return { ...EMPTY(), lines: block.lines.map((l) => l.text) };
  const { styles, pre, suf } = restyle(block, newText);

  // Hvor begynder hver oprindelig linje i den gamle tekst?
  const starts: number[] = [];
  let at = 0;
  for (const l of block.lines) {
    let i = old.indexOf(l.text, at);
    if (i < 0) i = old.indexOf(l.text.slice(0, -1), at); // orddelt linje
    i = i < 0 ? at : i;
    starts.push(i);
    at = i + Math.max(1, l.text.length - 1);
  }
  let k = 0;
  while (!full && k + 1 < starts.length && starts[k + 1]! <= pre) k++;
  // Et ord kan være blevet kort nok til at rykke en linje op.
  if (k > 0 && !block.hard[k - 1]) {
    const firstWord = newText.slice(starts[k]!).split(/[ \n]/)[0]!;
    const prev = block.lines[k - 1]!;
    if (firstWord && prev.left + measure(prev.text + " " + firstWord, prev.styles[0] ?? 0) <= block.right + 0.6) k--;
  }

  const restLeft = block.left;
  const firstLeft = block.left + block.firstIndent;
  const lineLeft = (row: number): number => (row === 0 ? firstLeft : restLeft);
  const wrapped = wrap(newText, styles, starts[k]!, (r) => block.right - lineLeft(k + r), measure);

  // Konvergens: når resten af teksten svarer til de sidste oprindelige linjer, beholdes og flyttes de blot.
  const shift = newText.length - old.length;
  let tail = block.lines.length;
  let used = wrapped.length;
  for (let w = 1; !full && w < wrapped.length && tail === block.lines.length; w++) {
    const s = wrapped[w]!.start;
    const oi = s - shift;
    const j = starts.indexOf(oi);
    if (j > 0 && oi >= old.length - suf && k + w >= 1 && wrapped[w - 1]!.hardEnd === !!block.hard[j - 1]) {
      tail = j;
      used = w;
    }
  }
  const outLines = wrapped.slice(0, used);
  const newCount = k + outLines.length + (block.lines.length - tail);
  const lineDelta = newCount - block.lines.length;
  const leading = block.leading;
  const base0 = block.lines[0]!.baseline;

  const add: Placement[] = [];
  outLines.forEach((o, r) => {
    const row = k + r;
    const baseline = base0 - row * leading;
    const line = newText.slice(o.start, o.end);
    if (!line.trim()) return;
    const runs: { text: string; style: number; at: number }[] = [];
    const justify = block.align === "justify" && !o.hardEnd && line.includes(" ");
    for (let i = o.start; i < o.end; ) {
      let j = i + 1;
      while (j < o.end && styles[j] === styles[i] && !(justify && newText[j] === " ")) j++;
      runs.push({ text: newText.slice(i, j), style: styles[i]!, at: i });
      i = j;
    }
    const total = runs.reduce((w, q) => w + measure(q.text, q.style), 0);
    const avail = block.right - lineLeft(row);
    const gaps = justify ? line.split(" ").length - 1 : 0;
    const extra = gaps > 0 ? Math.max(0, avail - total) / gaps : 0;
    let x = lineLeft(row);
    if (block.align === "center") x = (block.lines[0]!.left + block.lines[0]!.right) / 2 - total / 2;
    else if (block.align === "right") x = block.lines[0]!.right - total;
    for (const q of runs) {
      const lead = q.text.length - q.text.trimStart().length;
      const spaces = q.text.split(" ").length - 1;
      const t = q.text.trim();
      if (t) add.push({ text: t, style: q.style, x: x + measure(q.text.slice(0, lead), q.style) + (justify ? extra * (lead > 0 ? 1 : 0) : 0), baseline });
      x += measure(q.text, q.style) + extra * spaces;
    }
  });

  const remove = block.lines.slice(k, tail).flatMap((l) => l.keys);
  const move: Plan["move"] = [];
  const decorated = block.lines.slice(k, tail).some((l) => l.deco?.length);
  // Streger kan ikke ombrydes med teksten. En enkelt linje, der forbliver én linje, rettes dog (stregen bliver stående).
  if (decorated && (block.lines.length > 1 || newCount > 1)) return { ...EMPTY(), ok: false, reason: "decorated" };
  const tailShift = (k + outLines.length - tail) * leading;
  if (tail < block.lines.length && Math.abs(tailShift) > 0.001) {
    for (const l of block.lines.slice(tail)) for (const key of [...l.keys, ...(l.deco ?? [])]) move.push({ key, dy: -tailShift });
  }
  const plan: Plan = {
    ok: true,
    remove,
    add,
    move,
    lines: [...block.lines.slice(0, k).map((l) => l.text), ...outLines.map((o) => newText.slice(o.start, o.end)), ...block.lines.slice(tail).map((l) => l.text)],
    lineDelta,
    ...(decorated ? { decorKept: true } : {}),
  };
  return push(page, block, plan, lineDelta * leading, newCount);
}

/** Flytter alt, der følger efter afsnittet i samme spalte, med samme delta og tjekker bund og celler. */
function push(page: FlowPage, block: Block, plan: Plan, delta: number, newCount: number): Plan {
  const bl = block.box;
  const lastBase = block.lines[0]!.baseline - (newCount - 1) * block.leading;
  const newBottom = lastBase - 0.25 * block.size;
  const inBlock = new Set([...block.keys, ...block.lines.flatMap((l) => l.deco ?? [])]);
  const others = page.objects.filter((o) => !inBlock.has(o.key));

  // Sidefod: det nederste, der står adskilt i bunden af siden.
  const footZone = 0.09 * page.height;
  const footer = new Set(others.filter((o) => o.box[3] <= footZone && o.box[3] < bl[1]).map((o) => o.key));
  const footTop = Math.max(0, ...others.filter((o) => footer.has(o.key)).map((o) => o.box[3]));

  // Rammer og baggrunde, der omslutter afsnittet, samt lange lodrette streger flyttes aldrig.
  const frames = others.filter(
    (o) => o.kind === "path" && o.box[0] <= bl[0] + 1 && o.box[2] >= bl[2] - 1 && o.box[1] <= bl[1] + 1 && o.box[3] >= bl[3] - 1,
  );
  const fixed = new Set([...footer, ...frames.map((o) => o.key)]);
  for (const o of others) if (o.kind !== "text" && o.box[3] > bl[1] + 1) fixed.add(o.key);

  const content = others.filter((o) => !fixed.has(o.key));
  const lowest = Math.min(bl[1], ...content.map((o) => o.box[1]));
  // Bundmargen som sidens topmargen (36–72 pt). Står der allerede indhold længere nede, gælder dets underkant.
  // Et løbende sidehoved (øverst og adskilt fra resten) tæller ikke som topmargen.
  const texts = page.objects.filter((o) => o.kind === "text" && !o.invisible && o.box[3] > o.box[1]).map((o) => o.box).sort((a, b) => b[3] - a[3]);
  const head = texts.filter((b) => b[1] >= page.height - 0.065 * page.height);
  const headLow = Math.min(...head.map((b) => b[1]));
  const body = texts.filter((b) => b[3] <= headLow);
  const apart = head.length > 0 && body.length > 0 && headLow - body[0]![3] > 2 * (head[0]![3] - head[0]![1]);
  const top = (apart ? body[0] : texts[0])?.[3] ?? 0;
  const margin = Math.max(36, Math.min(72, page.height - top));
  const limit = Math.max(footTop > 0 ? footTop + 2 : 0, Math.min(margin, lowest));

  // Celle/ramme: kanterne flyttes aldrig. Er afsnittet i et felt, skubbes kun indholdet i det inderste felt, inden for feltet.
  const boxed = frames.filter((f) => f.box[2] - f.box[0] < 0.95 * page.width || f.box[3] - f.box[1] < 0.95 * page.height);
  const walls = others.filter((o) => o.kind === "path" && o.box[2] - o.box[0] <= 2 && o.box[3] >= bl[3] - 1 && o.box[1] <= bl[1] + 1);
  const celled = walls.some((w) => w.box[2] <= bl[0] + 1) && walls.some((w) => w.box[0] >= bl[2] - 1);
  const rules = celled
    ? others.filter((o) => o.kind === "path" && o.box[3] - o.box[1] <= 2 && o.box[0] <= bl[0] + 1 && o.box[2] >= bl[2] - 1 && o.box[3] <= bl[1] + 1)
    : [];
  const area = (b: Box): number => (b[2] - b[0]) * (b[3] - b[1]);
  const inner = boxed.reduce<FlowObject | null>((a, f) => (!a || area(f.box) < area(a.box) ? f : a), null);
  const floor = Math.max(inner?.box[1] ?? -Infinity, ...rules.map((r) => r.box[3]));
  const framed = floor > -Infinity;
  let pool = content;
  let lim = limit;
  if (framed) {
    if (delta > 0.001 && newBottom < floor - 0.5) {
      return { ...plan, ok: false, reason: "cell-full", overflowPt: floor - newBottom, remove: [], add: [], move: [] };
    }
    // Feltets sider: den inderste ramme, ellers nærmeste lodrette streg på hver side.
    const wallL = Math.max(inner?.box[0] ?? -Infinity, ...(rules.length ? walls.map((w) => w.box[2]).filter((x) => x <= bl[0] + 1) : []));
    const wallR = Math.min(inner?.box[2] ?? Infinity, ...(rules.length ? walls.map((w) => w.box[0]).filter((x) => x >= bl[2] - 1) : []));
    pool = content.filter((o) => o.box[1] >= floor - 0.5 && o.box[0] >= wallL - 1 && o.box[2] <= wallR + 1);
    lim = floor + 0.5;
  } else if (newBottom < limit - 0.5 && newBottom < bl[1] - 0.5) {
    return { ...plan, ok: false, reason: "overflow-bottom", overflowPt: limit - newBottom, remove: [], add: [], move: [] };
  }
  if (Math.abs(delta) <= 0.001) return plan;

  // Alt under afsnittet i samme spalte; det, der flytter, tager det med, der ligger under det selv.
  const column: Box = [Math.min(bl[0], block.left), bl[1], Math.max(bl[2], block.right), bl[3]];
  const below = pool.filter((o) => (o.box[1] + o.box[3]) / 2 < bl[1] + 1).sort((a, b) => b.box[3] - a.box[3]);
  const moved: FlowObject[] = [];
  const chosen = new Set<number>();
  const take = (o: FlowObject): void => {
    chosen.add(o.key);
    moved.push(o);
  };
  const inColumn = (o: FlowObject): boolean => hOverlap(o.box, column);
  // Celleagtigt: smal, enkeltlinjet tekst – ikke punkttegn og ikke en linje i en nabospaltes løbende tekst.
  const multi = new Map<number, boolean>();
  let allLines: Line[] | null = null;
  const running = (o: FlowObject): boolean => {
    let v = multi.get(o.key);
    if (v === undefined) {
      const b = findBlock(page, o.key, (allLines ??= buildLines(page)));
      v = (b?.lines.length ?? 1) > 1;
      for (const k of b?.keys ?? []) multi.set(k, v);
      multi.set(o.key, v);
    }
    return v;
  };
  const sameRow = (o: FlowObject): boolean => o.baseline !== undefined && Math.abs(o.baseline - block.lines[0]!.baseline) < 0.3 * block.size;
  const cellLike = (o: FlowObject): boolean =>
    o.kind === "text" &&
    o.baseline !== undefined &&
    !MARKER_ONLY.test(o.glyphs?.map((g) => g.c).join("") ?? "") &&
    o.box[2] - o.box[0] < 12 * block.size &&
    !running(o);
  // Kun et enkeltlinjefelt med naboceller på samme linje opfattes som en tabelrække.
  const tableRow =
    block.lines.length === 1 &&
    others.some((o) => sameRow(o) && cellLike(o));
  let changed = true;
  while (changed) {
    changed = false;
    for (const o of below) {
      if (chosen.has(o.key)) continue;
      const under = moved.some((m) => hOverlap(o.box, m.box) && (o.box[1] + o.box[3]) / 2 < (m.box[1] + m.box[3]) / 2);
      if (inColumn(o) || under) {
        take(o);
        changed = true;
      }
    }
    // Uliniede tabelrækker: korte naboceller på samme grundlinje følger med hele rækken.
    for (const o of tableRow ? below : []) {
      if (chosen.has(o.key) || o.kind !== "text" || o.baseline === undefined) continue;
      const mate = moved.find((m) => m.kind === "text" && Math.abs((m.baseline ?? -1e9) - o.baseline!) < 0.3 * block.size);
      if (!mate) continue;
      if (cellLike(o)) {
        take(o);
        changed = true;
      }
    }
  }

  // Punkttegn til venstre for flyttede linjer følger med dem.
  for (const o of below) {
    if (chosen.has(o.key) || o.kind !== "text" || o.baseline === undefined) continue;
    if (!MARKER_ONLY.test(o.glyphs?.map((g) => g.c).join("") ?? "")) continue;
    if (moved.some((m) => m.baseline !== undefined && Math.abs(m.baseline - o.baseline!) < 0.3 * block.size && m.box[0] >= o.box[2] - 1 && m.box[0] - o.box[2] < 4 * block.size)) take(o);
  }

  let finalMoved = moved;
  if (delta < 0) {
    // Ved opadgående flyt må intet rykke op i noget, der bliver stående.
    const stay = content.filter((o) => !chosen.has(o.key));
    const blocked = new Set<number>();
    const ordered = [...moved].sort((a, b) => b.box[3] - a.box[3]);
    for (const o of ordered) {
      const nb: Box = [o.box[0], o.box[1] - delta, o.box[2], o.box[3] - delta];
      const hits = stay.some((s) => overlapX(nb, s.box) > 1 && Math.min(nb[3], s.box[3]) - Math.max(nb[1], s.box[1]) > 1 && !(Math.min(o.box[3], s.box[3]) - Math.max(o.box[1], s.box[1]) > 1));
      const under = ordered.some((b) => blocked.has(b.key) && overlapX(b.box, o.box) > 1 && b.box[3] > o.box[3]);
      if (hits || under) blocked.add(o.key);
    }
    finalMoved = moved.filter((o) => !blocked.has(o.key));
  } else {
    const worst = Math.min(Infinity, ...finalMoved.map((o) => o.box[1] - delta));
    if (worst < lim - 0.5) return { ...plan, ok: false, reason: framed ? "cell-full" : "overflow-bottom", overflowPt: lim - worst, remove: [], add: [], move: [] };
  }
  plan.move.push(...finalMoved.map((o) => ({ key: o.key, dy: -delta })));
  return plan;
}
