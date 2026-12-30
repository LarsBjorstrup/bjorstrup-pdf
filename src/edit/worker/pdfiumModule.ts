// Typekontrakt for PDFium WASM-modulet (bryder cirkulær afhængighed mellem pdfiumDoc og paragraph).

export interface PdfiumModule {
  pdfium: {
    HEAPU8?: Uint8Array;
    wasmMemory?: WebAssembly.Memory;
    wasmExports: { malloc(size: number): number; free(ptr: number): void; memory?: WebAssembly.Memory };
  };
  PDFiumExt_Init(): void;
  FPDF_GetLastError(): number;
  FPDF_LoadMemDocument(ptr: number, size: number, password: string): number;
  FPDF_CloseDocument(doc: number): void;
  FPDF_GetPageCount(doc: number): number;
  FPDF_GetSignatureCount(doc: number): number;
  // D16: valgfri. Mangler én, tælles alle signaturfelter som signerede (fejler lukket).
  FPDF_GetSignatureObject?(doc: number, index: number): number;
  FPDFSignatureObj_GetContents?(sig: number, buf: number, len: number): number;
  FPDFSignatureObj_GetByteRange?(sig: number, buf: number, len: number): number;
  FPDFSignatureObj_GetSubFilter?(sig: number, buf: number, len: number): number;
  FPDFSignatureObj_GetTime?(sig: number, buf: number, len: number): number;
  FPDFSignatureObj_GetReason?(sig: number, buf: number, len: number): number;
  FPDFSignatureObj_GetDocMDPPermission?(sig: number): number;
  EPDF_IsEncrypted(doc: number): number | boolean;
  FPDF_GetSecurityHandlerRevision(doc: number): number;
  FPDF_GetDocUserPermissions(doc: number): number;
  EPDF_IsOwnerUnlocked(doc: number): number | boolean;
  FPDFCatalog_IsTagged(doc: number): number | boolean;
  FPDF_GetFormType(doc: number): number;
  FPDF_LoadPage(doc: number, index: number): number;
  FPDF_ClosePage(page: number): void;
  FPDFPage_CountObjects(page: number): number;
  FPDFPage_GetObject(page: number, index: number): number;
  FPDFPage_RemoveObject(page: number, obj: number): number | boolean;
  FPDFPage_InsertObjectAtIndex(page: number, obj: number, index: number): number | boolean;
  FPDFPageObj_Destroy(obj: number): void;
  FPDFPageObj_GetType(obj: number): number;
  FPDFPageObj_GetBounds(obj: number, left: number, bottom: number, right: number, top: number): number;
  FPDFPageObj_Transform(obj: number, a: number, b: number, c: number, d: number, e: number, f: number): void;
  FPDFPageObj_GetMatrix(obj: number, matrix: number): number | boolean;
  FPDFPageObj_SetMatrix(obj: number, matrix: number): number | boolean;
  FPDFPageObj_GetClipPath(obj: number): number;
  FPDFPageObj_TransformClipPath(obj: number, a: number, b: number, c: number, d: number, e: number, f: number): void;
  FPDFPageObj_GetFillColor(obj: number, r: number, g: number, b: number, a: number): number | boolean;
  FPDFPageObj_SetFillColor(obj: number, r: number, g: number, b: number, a: number): number | boolean;
  FPDFPageObj_GetStrokeColor(obj: number, r: number, g: number, b: number, a: number): number | boolean;
  FPDFPageObj_SetStrokeColor(obj: number, r: number, g: number, b: number, a: number): number | boolean;
  FPDFPageObj_GetStrokeWidth(obj: number, width: number): number | boolean;
  FPDFPageObj_SetStrokeWidth(obj: number, width: number): number | boolean;
  FPDFText_LoadPage(page: number): number;
  FPDFText_ClosePage(textPage: number): void;
  FPDFTextObj_GetText(obj: number, textPage: number, buf: number, len: number): number;
  FPDFTextObj_GetFontSize(obj: number, size: number): number | boolean;
  FPDFTextObj_GetFont(obj: number): number;
  FPDFTextObj_GetTextRenderMode(obj: number): number;
  /** Not in every build; without it replacement text is always filled (mode 0). */
  FPDFTextObj_SetTextRenderMode?(obj: number, mode: number): number | boolean;
  FPDFFont_GetBaseFontName(font: number, buf: number, len: number): number;
  /** `font` is a standard 14 font name (FPDF_BYTESTRING, marshalled like the password above). */
  FPDFPageObj_NewTextObj(doc: number, font: string, fontSize: number): number;
  FPDFText_SetText(obj: number, text: number): number | boolean;
  FPDFPageObj_NewImageObj(doc: number): number;
  FPDFBitmap_CreateEx(width: number, height: number, format: number, firstScan: number, stride: number): number;
  FPDFBitmap_Destroy(bitmap: number): void;
  FPDFImageObj_SetBitmap(pages: number, count: number, imageObj: number, bitmap: number): number | boolean;
  FPDFImageObj_GetBitmap(imageObj: number): number;
  FPDFImageObj_GetRenderedBitmap(doc: number, page: number, imageObj: number): number;
  FPDFPageObj_HasTransparency?(obj: number): number | boolean;
  FPDFBitmap_GetWidth(bitmap: number): number;
  FPDFBitmap_GetHeight(bitmap: number): number;
  FPDFBitmap_GetStride(bitmap: number): number;
  FPDFBitmap_GetFormat(bitmap: number): number;
  FPDFBitmap_GetBuffer(bitmap: number): number;
  FPDFPage_GenerateContent(page: number): number;
  FPDFPageObj_CreateTextObj?(doc: number, font: number, fontSize: number): number;
  FPDFText_CountChars(textPage: number): number;
  FPDFText_GetTextObject(textPage: number, index: number): number;
  FPDFText_GetUnicode(textPage: number, index: number): number;
  FPDFText_IsHyphen?(textPage: number, index: number): number;
  FPDFText_GetCharOrigin(textPage: number, index: number, x: number, y: number): number | boolean;
  /** Tegnets fulde boks efter skriftens tegnbredde (FS_RECTF: left, top, right, bottom). */
  FPDFText_GetLooseCharBox?(textPage: number, index: number, rect: number): number | boolean;
  FPDFText_GetCharBox(textPage: number, index: number, l: number, r: number, b: number, t: number): number | boolean;
  FPDFPage_GetCropBox?(page: number, l: number, b: number, r: number, t: number): number | boolean;
  FPDFPage_GetMediaBox?(page: number, l: number, b: number, r: number, t: number): number | boolean;
  FPDF_GetPageWidthF(page: number): number;
  FPDF_GetPageHeightF(page: number): number;
  FPDFPage_GetRotation(page: number): number;
  PDFiumExt_OpenFileWriter(): number;
  FPDF_SaveAsCopy(doc: number, writer: number, flags: number): number;
  PDFiumExt_GetFileWriterSize(writer: number): number;
  PDFiumExt_GetFileWriterData(writer: number, buf: number, size: number): number | undefined;
  PDFiumExt_CloseFileWriter(writer: number): void;
}
