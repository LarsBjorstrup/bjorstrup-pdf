// v1.23 (Esters D1): pennestreger er stempler med alt-teksten «Drawing». De markeres med klassen
// bj-pen-stroke, så pen.css kan skjule pdf.js' «Alt text»-knap på dem — også når Tegn er forladt,
// og også efter gem og genåbning (alt-teksten gemmes i PDF'en som /Alt og kommer med igen).
// Kendt begrænsning: kendetegnet er alt-teksten. Giver brugeren et indsat billede alt-teksten
// «Drawing», eller har et stempel fra et andet program /Alt (Drawing), skjules knappen også der.
export const PEN_STROKE_CLASS = "bj-pen-stroke";
const PEN_ALT_TEXT = "Drawing";

/** Sætter eller fjerner bj-pen-stroke på alle stempler under root efter deres alt-tekst. */
export function markPenStrokes(root: ParentNode): void {
  for (const editor of root.querySelectorAll<HTMLElement>(".stampEditor")) {
    const alt = editor.querySelector(".editToolbar .altText .tooltip")?.textContent?.trim() ?? "";
    editor.classList.toggle(PEN_STROKE_CLASS, alt === PEN_ALT_TEXT);
  }
}

const isEditor = (n: Node): boolean => n instanceof Element && (n.matches(".stampEditor") || n.querySelector(".stampEditor") !== null);

/** Kun ændringer i eller af stempler kan ændre markeringen; tekstlag og andre lag springes over. */
function relevant(r: MutationRecord): boolean {
  const t = r.target instanceof Element ? r.target : r.target.parentElement;
  if (t?.closest(".stampEditor")) return true;
  for (const n of r.addedNodes) if (isEditor(n)) return true;
  for (const n of r.removedNodes) if (isEditor(n)) return true;
  return false;
}

/** Holder markeringen ajour, når pdf.js opretter, genopbygger eller ændrer stempler. */
export function watchPenStrokes(root: HTMLElement): () => void {
  const observer = new MutationObserver((records) => {
    if (records.some(relevant)) markPenStrokes(root);
  });
  observer.observe(root, { childList: true, subtree: true, characterData: true });
  markPenStrokes(root);
  return () => observer.disconnect();
}
