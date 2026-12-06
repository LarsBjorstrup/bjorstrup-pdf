import path from "node:path";
import { describe, it, expect } from "vitest";
import { mimeTypeFor, resolveAppAssetPath } from "../../electron/protocolCore";

const root = path.resolve("/srv/folio/dist");

describe("resolveAppAssetPath", () => {
  it("resolves files inside dist", () => {
    expect(resolveAppAssetPath(root, "app://folio/index.html")).toBe(path.join(root, "index.html"));
    expect(resolveAppAssetPath(root, "app://folio/pdfjs/cmaps/78-H.bcmap")).toBe(path.join(root, "pdfjs", "cmaps", "78-H.bcmap"));
    expect(resolveAppAssetPath(root, "app://folio/a%20b.js")).toBe(path.join(root, "a b.js"));
  });

  it("maps the root to index.html", () => {
    expect(resolveAppAssetPath(root, "app://folio/")).toBe(path.join(root, "index.html"));
    expect(resolveAppAssetPath(root, "app://folio")).toBe(path.join(root, "index.html"));
  });

  it("rejects foreign urls, traversal, NUL and malformed escapes", () => {
    expect(resolveAppAssetPath(root, "app://other/index.html")).toBeNull();
    expect(resolveAppAssetPath(root, "https://folio/index.html")).toBeNull();
    expect(resolveAppAssetPath(root, "not a url")).toBeNull();
    expect(resolveAppAssetPath(root, "app://folio/..%2f..%2fetc%2fpasswd")).toBeNull();
    expect(resolveAppAssetPath(root, "app://folio/a%00.js")).toBeNull();
    expect(resolveAppAssetPath(root, "app://folio/%E0%A4%A")).toBeNull();
  });
});

describe("mimeTypeFor", () => {
  it("knows pdf.js asset types", () => {
    expect(mimeTypeFor("a.mjs")).toBe("text/javascript; charset=utf-8");
    expect(mimeTypeFor("a.wasm")).toBe("application/wasm");
    expect(mimeTypeFor("x.bcmap")).toBe("application/octet-stream");
    expect(mimeTypeFor("INDEX.HTML")).toBe("text/html; charset=utf-8");
    expect(mimeTypeFor("a.css")).toBe("text/css; charset=utf-8");
    expect(mimeTypeFor("file.unknown")).toBe("application/octet-stream");
  });
});
