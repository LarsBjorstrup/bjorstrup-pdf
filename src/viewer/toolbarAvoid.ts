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
const OBSTACLES = ".tool-pill, .toast";
/** Elementer, hvis attributter kan flytte, vise eller skjule en værktøjslinje. */
const LAYOUT = ".editToolbar, .annotationEditorLayer, .annotationEditorLayer > *, .page, .pdfViewer";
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
    if (r.attributeName === "style" && t.matches(BAR)) return false;
    return t.matches(LAYOUT);
  }
  if (t.closest(BAR)) return true; // knapper tilføjet eller fjernet: linjens størrelse ændres
  if (t.closest(".textLayer, .canvasWrapper")) return false;
  for (const n of r.addedNodes) if (has(n, BAR)) return true;
  return false;
}

/** Skærmforskydning pr. lokal px, når linjen forskydes (x, y) px i offset parentens koordinatsystem. */
function probe(bar: HTMLElement, natural: Box, x: number, y: number): Vec {
  bar.style.setProperty("translate", `${x}px ${y}px`);
  const r = bar.getBoundingClientRect();
  const len = Math.hypot(x, y);
  return { x: (r.left - natural.left) / len, y: (r.top - natural.top) / len };
}

/** Placerer én synlig værktøjslinje. Linjen er drejet med CSS rotate, og annotationen kan være transformeret. */
function place(bar: HTMLElement, obstacles: readonly Box[], bounds: Box): void {
  const editor = bar.parentElement;
  if (!editor) return;
  bar.style.removeProperty("translate"); // den naturlige plads måles uden vores forskydning
  const natural = bar.getBoundingClientRect();
  if (natural.width === 0 && natural.height === 0) return;
  const d = placeToolbar(natural, editor.getBoundingClientRect(), obstacles, bounds);
  if (d.x === 0 && d.y === 0) return;
  // «translate» virker før rotate i offset parentens system. Akserne måles direkte, så alle forældres transformationer er med.
  const t = toLocal(probe(bar, natural, PROBE_PX, 0), probe(bar, natural, 0, PROBE_PX), d);
  if (t) bar.style.setProperty("translate", `${px(t.x)} ${px(t.y)}`);
  else bar.style.removeProperty("translate");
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
    for (const el of doc.querySelectorAll(OBSTACLES)) {
      if (!sized.has(el)) {
        sized.add(el);
        resizes.observe(el);
      }
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) boxes.push(r);
    }
    return boxes;
  }

  function update(): void {
    frame = 0;
    if (held) return; // under træk: vent, til knappen slippes
    const obstacles = collectObstacles();
    const bounds = visibleBounds(container);
    for (const bar of container.querySelectorAll<HTMLElement>(BAR)) {
      if (!bar.classList.contains("hidden")) place(bar, obstacles, bounds);
    }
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
    if (records.some(layoutRelevant)) schedule();
  });
  layout.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: LAYOUT_ATTRS });
  const overlay = new MutationObserver((records) => {
    if (records.some(overlayRelevant)) schedule();
  });
  overlay.observe(container.closest(".app") ?? doc.body, {
    childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden"],
  });
  resizes.observe(container);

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
    for (const bar of container.querySelectorAll<HTMLElement>(BAR)) bar.style.removeProperty("translate");
  };
}
