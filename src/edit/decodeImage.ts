/** Aflæser en billedfil til RGBA-pixels, nedskaleret til maks. 4096 px på længste led. */
export async function decodeImageFile(imgFile: File): Promise<{ w: number; h: number; rgba: Uint8Array }> {
  const raw = await createImageBitmap(imgFile);
  const maxDim = 4096;
  const sc = Math.min(1, maxDim / Math.max(raw.width, raw.height, 1));
  const w = Math.max(1, Math.round(raw.width * sc));
  const h = Math.max(1, Math.round(raw.height * sc));
  try {
    const cv = document.createElement("canvas");
    cv.width = w;
    cv.height = h;
    const ctx = cv.getContext("2d");
    if (!ctx) throw new Error("Canvas context unavailable");
    ctx.drawImage(raw, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h);
    return { w, h, rgba: new Uint8Array(data.data.buffer, data.data.byteOffset, data.data.byteLength) };
  } finally {
    raw.close();
  }
}
