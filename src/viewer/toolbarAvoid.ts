// v1.26 (D19): pdf.js' lille .editToolbar til en valgt annotation sidder som standard under den og
// højrestillet. Der kan den dække den svævende .tool-pill og .toast-beskederne. Hvis linjens naturlige
// plads overlapper dem, flyttes linjen med CSS «translate» til en fri plads ved annotationen.
// Annotationen flyttes aldrig, og der rulles aldrig.

/** Rektangel i skærmkoordinater (som getBoundingClientRect). */
export interface Box { left: number; top: number; right: number; bottom: number }
export interface Vec { x: number; y: number }

/** Mindste afstand mellem værktøjslinjen og en forhindring (px). */
export const TOOLBAR_GAP = 6;
/** Prøveforskydning (px), som måler offset parentens akser på skærmen. */
const PROBE_PX = 100;
/** Afrunding: en plads helt ude ved kanten tæller stadig som inde i den synlige flade. */
const EPS = 0.5;

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), Math.max(lo, hi));
const overlaps = (a: Box, b: Box, gap: number): boolean =>
  a.left < b.right + gap && a.right > b.left - gap && a.top < b.bottom + gap && a.bottom > b.top - gap;
const inside = (a: Box, b: Box): boolean =>
  a.left >= b.left - EPS && a.right <= b.right + EPS && a.top >= b.top - EPS && a.bottom <= b.bottom + EPS;

/**
 * Skærmforskydningen fra værktøjslinjens naturlige plads til en fri plads.
 * Rækkefølgen er: over annotationen, til højre for den, til venstre for den, lige over forhindringerne.
 * Pladsen skal ligge helt inden for bounds. Er den naturlige plads fri, eller er ingen plads fri, gives {0, 0}.
 */
export function placeToolbar(bar: Box, editor: Box, obstacles: readonly Box[], bounds: Box, gap = TOOLBAR_GAP): Vec {
  const free = (b: Box): boolean => !obstacles.some((o) => overlaps(b, o, gap));
  if (free(bar)) return { x: 0, y: 0 };
  const w = bar.right - bar.left;
  const h = bar.bottom - bar.top;
  const at = (x: number, y: number): Box => ({ left: x, top: y, right: x + w, bottom: y + h });
  const inX = (x: number): number => clamp(x, bounds.left, bounds.right - w);
  const inY = (y: number): number => clamp(y, bounds.top, bounds.bottom - h);
  // Flugter linjen allerede med annotationen, beholdes den naturlige x/y. Ellers bruges nærmeste kant.
  const alongX = inX(clamp(bar.left, Math.min(editor.left, editor.right - w), Math.max(editor.left, editor.right - w)));
  const alongY = inY(clamp(bar.top, Math.min(editor.top, editor.bottom - h), Math.max(editor.top, editor.bottom - h)));
  // Lige over forhindringerne: løft linjen over hver forhindring, den rammer. Den stiger hver gang, så løkken ender.
  const x = inX(bar.left);
  let y = bar.top;
  for (let i = 0; i < obstacles.length; i++) {
    const hit = obstacles.find((o) => overlaps(at(x, y), o, gap));
    if (!hit) break;
    y = hit.top - gap - h;
  }
  const candidates = [
    at(alongX, editor.top - gap - h),
    at(editor.right + gap, alongY),
    at(editor.left - gap - w, alongY),
    at(x, y),
  ];
  const best = candidates.find((c) => inside(c, bounds) && free(c));
  return best ? { x: best.left - bar.left, y: best.top - bar.top } : { x: 0, y: 0 };
}

const shift = (b: Box, d: Vec): Box => ({ left: b.left + d.x, top: b.top + d.y, right: b.right + d.x, bottom: b.bottom + d.y });
const area = (a: Box, b: Box): number =>
  Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

/**
 * v1.27 (D28): skærmforskydning, der holder en menu eller popup fra dokumentet helt inde i bounds og fri af
 * forhindringerne. Er den naturlige plads fri, flyttes intet. Ellers prøves pladserne omkring ankeret (over, under,
 * til højre, til venstre) og derefter den nærmeste frie plads. keepClear dækkes kun, hvis intet andet er muligt.
 * Er ankeret rullet ud af syne, bliver popuppen, hvor den er.
 */
export function placePopup(pop: Box, anchor: Box, obstacles: readonly Box[], bounds: Box, keepClear: readonly Box[] = [], gap = TOOLBAR_GAP): Vec {
  const w = pop.right - pop.left;
  const h = pop.bottom - pop.top;
  const free = (b: Box): boolean => inside(b, bounds) && !obstacles.some((o) => overlaps(b, o, gap));
  if (free(pop) || !overlaps(anchor, bounds, 0)) return { x: 0, y: 0 };
  const at = (x: number, y: number): Box => ({ left: x, top: y, right: x + w, bottom: y + h });
  const inX = (x: number): number => clamp(x, bounds.left, bounds.right - w);
  const inY = (y: number): number => clamp(y, bounds.top, bounds.bottom - h);
  const x = inX(pop.left);
  const y = inY(pop.top);
  const around = [
    at(x, anchor.top - gap - h),
    at(x, anchor.bottom + gap),
    at(anchor.right + gap, y),
    at(anchor.left - gap - w, y),
  ];
  const avoid = [anchor, ...keepClear];
  const clear = (b: Box): boolean => !avoid.some((o) => overlaps(b, o, 0));
  let best = around.find((c) => free(c) && clear(c));
  if (!best) {
    const xs = [x, bounds.left, inX(bounds.right), ...around.map((c) => inX(c.left))];
    const ys = [y, bounds.top, inY(bounds.bottom), ...around.map((c) => inY(c.top))];
    for (const o of [...obstacles, ...avoid]) {
      xs.push(inX(o.left - gap - w), inX(o.right + gap));
      ys.push(inY(o.top - gap - h), inY(o.bottom + gap));
    }
    let score = Infinity;
    for (const cx of xs) for (const cy of ys) {
      const c = at(cx, cy);
      const hidden = obstacles.reduce((s, o) => s + area(c, o), 0) + (w * h - area(c, bounds));
      const s = (free(c) ? 0 : 1e12 + Math.max(0, hidden) * 1e6) + avoid.reduce((t, o) => t + area(c, o), 0) * 1e3
        + Math.hypot(cx - pop.left, cy - pop.top);
      if (s < score) { score = s; best = c; }
    }
  }
  return best ? { x: best.left - pop.left, y: best.top - pop.top } : { x: 0, y: 0 };
}

/**
 * v1.27 (D28): den største frie flade i bounds uden forhindringer. Bruges, når en popup er for stor til at være fri.
 */
export function largestRoom(obstacles: readonly Box[], bounds: Box, gap = TOOLBAR_GAP): Box {
  let rooms: Box[] = [bounds];
  for (const o of obstacles) {
    const next: Box[] = [];
    for (const r of rooms) {
      if (!overlaps(r, o, gap)) { next.push(r); continue; }
      for (const c of [
        { ...r, bottom: o.top - gap }, { ...r, top: o.bottom + gap },
        { ...r, right: o.left - gap }, { ...r, left: o.right + gap },
      ]) if (c.right - c.left > 0 && c.bottom - c.top > 0) next.push(c);
    }
    rooms = next.filter((a, i) => !next.some((b, j) => i !== j && b.left <= a.left && b.top <= a.top && b.right >= a.right && b.bottom >= a.bottom
      && (j < i || area(a, b) < (b.right - b.left) * (b.bottom - b.top))));
  }
  let best = bounds;
  let size = -1;
  for (const r of rooms) {
    const s = (r.right - r.left) * (r.bottom - r.top);
    if (s > size) { size = s; best = r; }
  }
  return best;
}

/**
 * Løser ex·t.x + ey·t.y = d. ex og ey er skærmforskydningen pr. lokal px langs offset parentens akser.
 * d er den ønskede skærmforskydning, og t er det, der skal skrives i «translate». Giver null, hvis akserne er udartede.
 */
export function toLocal(ex: Vec, ey: Vec, d: Vec): Vec | null {
  const det = ex.x * ey.y - ey.x * ex.y;
  if (!(Math.abs(det) > 1e-6)) return null;
  return { x: (d.x * ey.y - ey.x * d.y) / det, y: (ex.x * d.y - d.x * ex.y) / det };
}

const BAR = ".editToolbar";
/** v1.27 (D28): alt, der åbnes fra den lille værktøjslinje, og selvstændige popups i dokumentet. */
const MENU = '.dropdown, .tooltip, [role="menu"], [role="listbox"], [role="tooltip"], [role="dialog"]';
const POPUP = ".annotationLayer .popupAnnotation, .commentPopup";
/** Appens flader, der kan ligge over dokumentet. */
const OBSTACLES = ".tool-pill, .toast, .bjpdf-busy-pill, .sig-panel, .sidebar, .search-panel";
/** Elementer, hvis attributter kan flytte, vise eller skjule en værktøjslinje. */
const LAYOUT = ".editToolbar, .editToolbar *, .annotationEditorLayer, .annotationEditorLayer > *, .annotationLayer, .popupAnnotation, .commentPopup, .page, .pdfViewer";
const LAYOUT_ATTRS = ["class", "style", "hidden", "data-editor-rotation", "data-main-rotation"];

const elementOf = (n: Node): Element | null => (n instanceof Element ? n : n.parentElement);
const has = (n: Node, sel: string): boolean => n instanceof Element && (n.matches(sel) || n.querySelector(sel) !== null);
const px = (v: number): string => `${Math.round(v * 100) / 100}px`;

/** Containerens synlige indre flade uden rullebjælker. */
function visibleBounds(c: HTMLElement): Box {
  const r = c.getBoundingClientRect();
  const left = r.left + c.clientLeft;
  const top = r.top + c.clientTop;
  return { left, top, right: left + c.clientWidth, bottom: top + c.clientHeight };
}

/** Kun værktøjslinjer, redigeringslag, sider og zoom er interessante. Tekstlag og lærred springes hurtigt over. */
function layoutRelevant(r: MutationRecord): boolean {
  const t = elementOf(r.target);
  if (!t) return false;
  if (r.type === "attributes") {
    // Vores egen «translate» på linjen må ikke starte en ny runde, så der opstår ingen feedback-løkke.
    if (r.attributeName === "style" && (t.matches(BAR) || t.closest(BAR))) return false;
    // pdf.js viser og skjuler noter med «hidden». «style» på en note er vores egen placering.
    if (r.attributeName === "style" && t.matches(POPUP)) return false;
    return t.matches(LAYOUT);
  }
  if (t.closest(BAR)) return true; // knapper tilføjet eller fjernet: linjens størrelse ændres
  if (t.closest(".textLayer, .canvasWrapper")) return false;
  for (const n of r.addedNodes) if (has(n, BAR) || has(n, POPUP)) return true;
  return false;
}

/** Skærmforskydning pr. lokal px, når linjen forskydes (x, y) px i offset parentens koordinatsystem. */
function probe(bar: HTMLElement, natural: Box, x: number, y: number): Vec {
  bar.style.setProperty("translate", `${x}px ${y}px`);
  const r = bar.getBoundingClientRect();
  const len = Math.hypot(x, y);
  return { x: (r.left - natural.left) / len, y: (r.top - natural.top) / len };
}

const empty = (b: Box): boolean => b.right - b.left <= 0 && b.bottom - b.top <= 0;

/** Skriver skærmforskydningen d som «translate» i offset parentens koordinater. natural er målt uden forskydning. */
function move(el: HTMLElement, natural: Box, d: Vec): void {
  if (d.x === 0 && d.y === 0) return;
  // «translate» virker før rotate i offset parentens system. Akserne måles direkte, så alle forældres transformationer er med.
  const t = toLocal(probe(el, natural, PROBE_PX, 0), probe(el, natural, 0, PROBE_PX), d);
  if (t) el.style.setProperty("translate", `${px(t.x)} ${px(t.y)}`);
  else el.style.removeProperty("translate");
}

function naturalBox(el: HTMLElement): Box {
  if (el.style.getPropertyValue("translate")) el.style.removeProperty("translate");
  return el.getBoundingClientRect();
}

/** Placerer én synlig værktøjslinje og det, der er åbnet fra den. Linjen kan være drejet med CSS rotate. */
function place(bar: HTMLElement, obstacles: readonly Box[], bounds: Box): void {
  const editor = bar.parentElement;
  if (!editor) return;
  const natural = naturalBox(bar);
  if (empty(natural)) return;
  const ed = editor.getBoundingClientRect();
  let d = placeToolbar(natural, ed, obstacles, bounds);
  // D28: også ved kanten og når D19 ikke fandt en plads.
  if (d.x === 0 && d.y === 0) d = placePopup(natural, ed, obstacles, bounds);
  move(bar, natural, d);
  const placed = shift(natural, d);
  for (const menu of bar.querySelectorAll<HTMLElement>(MENU)) {
    if (menu.parentElement?.closest(MENU)) continue;
    const m = naturalBox(menu);
    if (!flat(m)) move(menu, m, placePopup(m, placed, obstacles, bounds));
  }
}

const LIMITS = ["box-sizing", "max-width", "max-height", "overflow"];
const flat = (b: Box): boolean => b.right - b.left <= 0 || b.bottom - b.top <= 0;
/** Noter, der er fastgjort med klik eller Enter, eller som stod åbne uden mus over ikonet. */
const pinned = new WeakSet<Element>();

function unlimit(pop: HTMLElement): void {
  const inner = pop.querySelector<HTMLElement>(":scope > .popup");
  for (const p of LIMITS) if (inner?.style.getPropertyValue(p)) inner.style.removeProperty(p);
}

function ownersOf(pop: HTMLElement): Element[] {
  // pdf.js adskiller id'erne med komma.
  const ids = (pop.getAttribute("aria-controls") ?? "").split(/[\s,]+/).filter(Boolean);
  return ids.map((id) => pop.ownerDocument.getElementById(id)).filter((e): e is HTMLElement => !!e);
}

/** Placerer en selvstændig popup, fx en note i PDF'en. Notens eget ikon holdes frit. */
function placeNote(pop: HTMLElement, obstacles: readonly Box[], bounds: Box): void {
  const inner = pop.querySelector<HTMLElement>(":scope > .popup");
  const scrolled = inner?.scrollTop ?? 0;
  unlimit(pop);
  let natural = naturalBox(pop);
  if (flat(natural)) return;
  const els = ownersOf(pop);
  const owners = els.map((e) => e.getBoundingClientRect()).filter((b) => !flat(b));
  const anchor: Box = owners[0] ?? natural;
  if (!overlaps(anchor, bounds, 0)) return;
  const hovered = els.some((e) => e.matches(":hover"));
  if (!hovered && els.length) pinned.add(pop);
  const hoverOnly = hovered && !pinned.has(pop) && !pop.classList.contains("focused");

  const fits = (b: Box, obs: readonly Box[]): boolean => inside(b, bounds) && !obs.some((o) => overlaps(b, o, 0));
  let d = placePopup(natural, anchor, obstacles, bounds, owners);
  if (d.x === 0 && d.y === 0 && fits(natural, obstacles)) return;
  const both = [...obstacles, ...owners];
  if (fits(shift(natural, d), both)) { move(pop, natural, d); return; }

  // For stor: begræns størrelsen til den største frie flade ved siden af ikonet og lad indholdet rulle.
  // Dækker en note, der kun vises ved hover, sit ikon, forlader musen ikonet, og noten blinker.
  const usable = (b: Box): boolean => b.right - b.left >= 120 && b.bottom - b.top >= 60 && fits(b, both);
  let room = largestRoom(both, bounds);
  let obs: readonly Box[] = both;
  if (!usable(room)) {
    if (hoverOnly) return;
    room = largestRoom(obstacles, bounds);
    obs = obstacles;
    if (fits(shift(natural, d), obstacles)) { move(pop, natural, d); return; }
  }
  if (inner) {
    const ex = probe(pop, natural, PROBE_PX, 0);
    pop.style.removeProperty("translate");
    const scale = Math.hypot(ex.x, ex.y) || 1;
    // Noter med «norotate» står oprejst på skærmen. 8 px til rammen.
    const turned = Math.abs(ex.y) > Math.abs(ex.x) && !pop.classList.contains("norotate");
    const rw = room.right - room.left - 8, rh = room.bottom - room.top - 8;
    inner.style.setProperty("box-sizing", "border-box");
    inner.style.setProperty("max-width", px(Math.max(40, (turned ? rh : rw) / scale)));
    inner.style.setProperty("max-height", px(Math.max(40, (turned ? rw : rh) / scale)));
    inner.style.setProperty("overflow", "auto");
    if (scrolled) inner.scrollTop = scrolled;
    natural = pop.getBoundingClientRect();
  }
  d = placePopup(natural, owners[0] ?? natural, obs, bounds, owners);
  if (hoverOnly && !fits(shift(natural, d), both)) { unlimit(pop); return; }
  move(pop, natural, d);
}

/** Holder valgte annotationers værktøjslinjer fri af .tool-pill og .toast. Returnerer oprydningen. */
export function watchEditorToolbar(container: HTMLElement): () => void {
  const doc = container.ownerDocument;
  const win = doc.defaultView ?? window;
  const ac = new AbortController();
  const { signal } = ac;
  let frame = 0;
  let held = false;
  const sized = new Set<Element>();

  const schedule = (): void => {
    if (!frame) frame = win.requestAnimationFrame(update);
  };
  // Pillen og beskederne vises, skjules eller skifter størrelse. display:none giver også en størrelsesændring.
  const resizes = new ResizeObserver(schedule);

  function collectObstacles(): Box[] {
    for (const el of sized) {
      if (!el.isConnected) {
        resizes.unobserve(el);
        sized.delete(el);
      }
    }
    const boxes: Box[] = [];
    const view = visibleBounds(container);
    for (const el of doc.querySelectorAll(OBSTACLES)) {
      if (!sized.has(el)) {
        sized.add(el);
        resizes.observe(el);
      }
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && area(r, view) > 0) boxes.push(r);
    }
    return boxes;
  }

  function update(): void {
    frame = 0;
    // Under træk venter værktøjslinjen, til knappen slippes.
    const bars = held ? [] : [...container.querySelectorAll<HTMLElement>(BAR)].filter((b) => !b.classList.contains("hidden"));
    const notes = [...container.querySelectorAll<HTMLElement>(POPUP)].filter((p) => !p.hidden);
    if (!bars.length && !notes.length) return;
    const obstacles = collectObstacles();
    const bounds = visibleBounds(container);
    for (const bar of bars) place(bar, obstacles, bounds);
    for (const note of notes) placeNote(note, obstacles, bounds);
  }

  const overlayRelevant = (r: MutationRecord): boolean => {
    const t = elementOf(r.target);
    if (!t || container.contains(t)) return false; // container-ændringer, også vores egne, håndteres ovenfor
    if (t.closest(OBSTACLES)) return true;
    for (const n of r.addedNodes) if (has(n, OBSTACLES)) return true;
    for (const n of r.removedNodes) if (has(n, OBSTACLES)) return true;
    return false;
  };

  const layout = new MutationObserver((records) => {
    for (const r of records) if (r.attributeName === "hidden" && r.target instanceof HTMLElement && r.target.hidden) pinned.delete(r.target);
    // D28: en menu, der åbnes, placeres før næste tegning.
    if (records.some(layoutRelevant)) {
      if (records.some((r) => elementOf(r.target)?.closest(`${BAR}, ${POPUP}`) && !(r.type === "attributes" && r.attributeName === "style"))) {
        if (frame) win.cancelAnimationFrame(frame);
        update();
      } else schedule();
    }
  });
  layout.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: LAYOUT_ATTRS });
  const overlay = new MutationObserver((records) => {
    if (records.some(overlayRelevant)) schedule();
  });
  overlay.observe(container.closest(".app") ?? doc.body, {
    childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden"],
  });
  resizes.observe(container);

  // D28: et klik eller Enter på en notes ikon fastgør den.
  const pin = (e: Event): void => {
    if (e instanceof KeyboardEvent && e.key !== "Enter") return;
    const t = e.target instanceof Element ? e.target.closest(".annotationLayer section") : null;
    if (!t || t.matches(POPUP)) return;
    win.setTimeout(() => {
      for (const p of container.querySelectorAll<HTMLElement>(POPUP)) {
        if (!p.hidden && ownersOf(p).includes(t)) { pinned.add(p); schedule(); }
      }
    }, 0);
  };
  for (const type of ["click", "keydown"] as const) container.addEventListener(type, pin, { capture: true, signal });
  container.addEventListener("pointerdown", () => { held = true; }, { capture: true, signal });
  const release = (e: Event): void => {
    if (e.type === "blur" && e.target !== win) return; // kun vinduet mister fokus, ikke et element under træk
    if (held) {
      held = false;
      schedule();
    }
  };
  for (const type of ["pointerup", "pointercancel", "blur"] as const) win.addEventListener(type, release, { capture: true, signal });
  container.addEventListener("scroll", schedule, { passive: true, signal });
  // En besked med ind-animation måles igen, når den står stille.
  for (const type of ["animationend", "transitionend"] as const) {
    doc.addEventListener(type, (e) => { if (e.target instanceof Element && e.target.closest(OBSTACLES)) schedule(); }, { capture: true, signal });
  }
  win.addEventListener("resize", schedule, { signal });
  schedule();

  return () => {
    ac.abort();
    layout.disconnect();
    overlay.disconnect();
    resizes.disconnect();
    if (frame) win.cancelAnimationFrame(frame);
    frame = 0;
    for (const el of container.querySelectorAll<HTMLElement>(`${BAR}, ${BAR} *, ${POPUP}`)) el.style.removeProperty("translate");
    for (const el of container.querySelectorAll<HTMLElement>(POPUP)) unlimit(el);
  };
}
