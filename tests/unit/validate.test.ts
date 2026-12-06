import { describe, it, expect } from "vitest";
import {
  findPdfInArgv,
  isAbsolutePathFor,
  isAllowedRequestUrl,
  isTrustedUrl,
  isVideoOnlyMediaRequest,
  looksLikePdf,
  sanitizePdfFileName,
  validateExternalUrl,
  validatePdfPath,
  validateSaveDialogRequest,
  validateSaveRequest,
  validateTitleBarTheme,
  type MediaRequestInfo,
} from "../../electron/validate";

const trust = { appOrigin: "app://folio", devServerUrl: null };
const devTrust = { appOrigin: "app://folio", devServerUrl: "http://localhost:5173" };
const pdf = new TextEncoder().encode("%PDF-1.7\n%%EOF\n");

describe("origins and requests", () => {
  it("isTrustedUrl", () => {
    expect(isTrustedUrl("app://folio/index.html", trust)).toBe(true);
    expect(isTrustedUrl("app://evil/index.html", trust)).toBe(false);
    expect(isTrustedUrl("https://folio/", trust)).toBe(false);
    expect(isTrustedUrl(null, trust)).toBe(false);
    expect(isTrustedUrl("not a url", trust)).toBe(false);
    expect(isTrustedUrl("http://localhost:5173/src/x.ts", devTrust)).toBe(true);
    expect(isTrustedUrl("http://localhost:5174/", devTrust)).toBe(false);
  });

  it("isAllowedRequestUrl blocks remote hosts", () => {
    expect(isAllowedRequestUrl("app://folio/a.js", null)).toBe(true);
    expect(isAllowedRequestUrl("data:text/plain,hi", null)).toBe(true);
    expect(isAllowedRequestUrl("blob:app://folio/x", null)).toBe(true);
    expect(isAllowedRequestUrl("https://example.com/", null)).toBe(false);
    expect(isAllowedRequestUrl("http://localhost:5173/", null)).toBe(false);
    expect(isAllowedRequestUrl("ws://localhost:5173/", "http://localhost:5173")).toBe(true);
    expect(isAllowedRequestUrl("http://evil.com/", "http://localhost:5173")).toBe(false);
  });

  it("isVideoOnlyMediaRequest", () => {
    const ok: MediaRequestInfo = { permission: "media", fromMainWindow: true, requestingUrl: "app://folio/index.html", mediaTypes: ["video"] };
    expect(isVideoOnlyMediaRequest(ok, trust)).toBe(true);
    expect(isVideoOnlyMediaRequest({ ...ok, mediaTypes: ["video", "audio"] }, trust)).toBe(false);
    expect(isVideoOnlyMediaRequest({ ...ok, mediaTypes: [] }, trust)).toBe(false);
    expect(isVideoOnlyMediaRequest({ ...ok, mediaTypes: undefined }, trust)).toBe(false);
    expect(isVideoOnlyMediaRequest({ ...ok, fromMainWindow: false }, trust)).toBe(false);
    expect(isVideoOnlyMediaRequest({ ...ok, permission: "geolocation" }, trust)).toBe(false);
    expect(isVideoOnlyMediaRequest({ ...ok, requestingUrl: "https://x.com/" }, trust)).toBe(false);
  });
});

describe("paths", () => {
  it("isAbsolutePathFor", () => {
    expect(isAbsolutePathFor("C:\\x.pdf", "win32")).toBe(true);
    expect(isAbsolutePathFor("\\\\server\\share\\a.pdf", "win32")).toBe(true);
    expect(isAbsolutePathFor("\\\\?\\C:\\a.pdf", "win32")).toBe(false);
    expect(isAbsolutePathFor("rel\\a.pdf", "win32")).toBe(false);
    expect(isAbsolutePathFor("/a.pdf", "linux")).toBe(true);
    expect(isAbsolutePathFor("a.pdf", "linux")).toBe(false);
  });

  it("validatePdfPath", () => {
    expect(validatePdfPath("C:\\Docs\\..\\a.pdf", "win32")).toBe("C:\\a.pdf");
    expect(validatePdfPath("/home/u/./x/../a.PDF", "linux")).toBe("/home/u/a.PDF");
    expect(validatePdfPath("/a.txt", "linux")).toBeNull();
    expect(validatePdfPath("/a\u0001.pdf", "linux")).toBeNull();
    expect(validatePdfPath("a.pdf", "linux")).toBeNull();
    expect(validatePdfPath("", "linux")).toBeNull();
    expect(validatePdfPath(42, "linux")).toBeNull();
  });

  it("findPdfInArgv", () => {
    const exists = (p: string): boolean => p === "/home/u/doc.pdf";
    expect(findPdfInArgv(["--flag", "a.txt", "-x.pdf", "doc.pdf"], "/home/u", exists, "linux")).toBe("/home/u/doc.pdf");
    expect(findPdfInArgv(["missing.pdf"], "/home/u", exists, "linux")).toBeNull();
    expect(findPdfInArgv(["C:\\app\\Bjorstrup-PDF.exe", "D:\\f\\b.pdf"], "C:\\", () => true, "win32")).toBe("D:\\f\\b.pdf");
  });
});

describe("save validation", () => {
  it("looksLikePdf", () => {
    expect(looksLikePdf(pdf)).toBe(true);
    expect(looksLikePdf(new TextEncoder().encode("junk\n%PDF-1.4"))).toBe(true);
    expect(looksLikePdf(new TextEncoder().encode("hello world"))).toBe(false);
    expect(looksLikePdf(new Uint8Array(3))).toBe(false);
  });

  it("validateSaveRequest", () => {
    expect(validateSaveRequest({ path: "/tmp/a.pdf", bytes: pdf, mode: "save" }, "linux")).toEqual({ path: "/tmp/a.pdf", bytes: pdf, mode: "save" });
    expect(validateSaveRequest({ path: "/tmp/a.pdf", bytes: pdf.buffer, mode: "export" }, "linux")?.bytes.byteLength).toBe(pdf.byteLength);
    expect(validateSaveRequest({ path: "/tmp/a.pdf", bytes: pdf, mode: "delete" }, "linux")).toBeNull();
    expect(validateSaveRequest({ path: "/tmp/a.txt", bytes: pdf, mode: "save" }, "linux")).toBeNull();
    expect(validateSaveRequest({ path: "/tmp/a.pdf", bytes: new TextEncoder().encode("not a pdf file"), mode: "save" }, "linux")).toBeNull();
    expect(validateSaveRequest({ path: "/tmp/a.pdf", bytes: new TextEncoder().encode("%PDF-1"), mode: "save" }, "linux")).toBeNull();
    expect(validateSaveRequest({ path: "/tmp/a.pdf", bytes: [37, 80], mode: "save" }, "linux")).toBeNull();
    expect(validateSaveRequest(null, "linux")).toBeNull();
  });

  it("sanitizePdfFileName", () => {
    expect(sanitizePdfFileName("report")).toBe("report.pdf");
    expect(sanitizePdfFileName("a/b\\c:d.pdf")).toBe("c_d.pdf");
    expect(sanitizePdfFileName("CON")).toBe("_CON.pdf");
    expect(sanitizePdfFileName("")).toBe("document.pdf");
    expect(sanitizePdfFileName(123)).toBe("document.pdf");
    expect(sanitizePdfFileName("name. .pdf")).toBe("name.pdf");
    expect(sanitizePdfFileName("x".repeat(300))).toHaveLength(200);
  });

  it("validateSaveDialogRequest", () => {
    expect(validateSaveDialogRequest({ defaultName: "x", kind: "export", defaultDirectory: "C:\\Docs" }, "win32")).toEqual({
      defaultName: "x.pdf",
      kind: "export",
      defaultDirectory: "C:\\Docs",
    });
    expect(validateSaveDialogRequest({ defaultName: "x", kind: "saveAs", defaultDirectory: "rel" }, "win32")).toEqual({ defaultName: "x.pdf", kind: "saveAs" });
    expect(validateSaveDialogRequest({ defaultName: "x", kind: "open" }, "win32")).toBeNull();
  });

  it("validateExternalUrl and validateTitleBarTheme", () => {
    expect(validateExternalUrl("https://example.com")).toBe("https://example.com/");
    expect(validateExternalUrl("http://example.com/a?b=1")).toBe("http://example.com/a?b=1");
    expect(validateExternalUrl("javascript:alert(1)")).toBeNull();
    expect(validateExternalUrl("file:///C:/x")).toBeNull();
    expect(validateExternalUrl("https://u:p@example.com/")).toBeNull();
    expect(validateExternalUrl(5)).toBeNull();
    expect(validateTitleBarTheme("dark")).toBe("dark");
    expect(validateTitleBarTheme("system")).toBeNull();
  });
});
