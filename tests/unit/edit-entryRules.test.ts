import { describe, expect, it } from "vitest";
import { evaluateEntry } from "../../src/edit/entryRules";
import type { ProbeResult } from "../../src/edit/protocol";

const base: ProbeResult = { pages: 1, signatures: 0, encrypted: false, secRev: 0, userPerm: 0xffffffff, ownerUnlocked: false, tagged: false, formType: 0 };

describe("evaluateEntry", () => {
  it("allows a plain document", () => {
    expect(evaluateEntry(base)).toEqual({ allow: true });
  });

  it("refuses signed documents first", () => {
    const r = evaluateEntry({ ...base, signatures: 1, formType: 2, tagged: true });
    expect(r.allow).toBe(false);
    expect(r.message).toBe("This PDF is digitally signed. Editing signed PDFs is not available in this version.");
  });

  it.each([2, 3])("refuses XFA form type %i", (formType) => {
    expect(evaluateEntry({ ...base, formType }).message).toBe("XFA forms are read-only and can't be edited.");
  });

  it("allows AcroForm (form type 1)", () => {
    expect(evaluateEntry({ ...base, formType: 1 }).allow).toBe(true);
  });

  it("refuses when the modify bit is off and the owner is not unlocked", () => {
    const r = evaluateEntry({ ...base, encrypted: true, secRev: 4, userPerm: 0xfffffff4 });
    expect(r).toEqual({ allow: false, message: "The document's permissions do not allow editing." });
  });

  it("treats owner-unlocked as permitted but still refuses encrypted files in this version", () => {
    const r = evaluateEntry({ ...base, encrypted: true, userPerm: 0xfffffff4, ownerUnlocked: true });
    expect(r.message).toBe("Editing password-protected PDFs is not available in this version.");
  });

  it("refuses encrypted files with the modify bit set", () => {
    expect(evaluateEntry({ ...base, encrypted: true }).message).toBe(
      "Editing password-protected PDFs is not available in this version.",
    );
  });

  it("allows tagged documents with a notice", () => {
    const r = evaluateEntry({ ...base, tagged: true });
    expect(r.allow).toBe(true);
    expect(r.notice).toBe("This is a tagged (accessible) PDF. Edits may affect how screen readers read it.");
  });
});
