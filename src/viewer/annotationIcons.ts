// v1.27 (D29): pdf.js henter ikoner til noter og vedhæftninger under kørslen (kopieret af scripts/copy-pdfjs-assets.mjs).
export const PDF_IMAGES_PATH = "./pdfjs/images/";

/** Ikonerne i pdfjs-dist/web/images. */
export const ANNOTATION_ICONS: ReadonlySet<string> = new Set([
  "check", "comment", "help", "insert", "key", "newparagraph", "noicon", "note", "paperclip", "paragraph", "pushpin",
]);

/** Andre programmer bruger egne ikonnavne (fx «Star»). De får standardikonet i stedet for et ødelagt billede. */
export function annotationIconSrc(src: string): string {
  const m = /annotation-(.*)\.svg$/.exec(src);
  return m && ANNOTATION_ICONS.has(m[1] ?? "") ? src : PDF_IMAGES_PATH + "annotation-note.svg";
}

export function fixAnnotationIcons(root: ParentNode): void {
  for (const img of root.querySelectorAll<HTMLImageElement>(".textAnnotation img")) {
    const src = img.getAttribute("src") ?? "";
    const fixed = annotationIconSrc(src);
    if (fixed !== src) img.setAttribute("src", fixed);
  }
}
