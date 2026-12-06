import { describe, it, expect } from "vitest";
import {
  MAX_TEXT_LENGTH,
  REMOVED,
  START_LOG_MAX_BYTES,
  appendLogLine,
  errorSummary,
  formatLine,
  rotatedPath,
  sanitize,
  shouldRotate,
  type LogFs,
} from "../../electron/startLogCore";

const meta = { now: new Date("2026-01-02T03:04:05.000Z"), pid: 42 };

describe("formatLine", () => {
  it("writes time, pid, event and fields on one line", () => {
    expect(formatLine("start", { version: "1.0.3", packaged: true, exitCode: 0 }, meta)).toBe(
      "2026-01-02T03:04:05.000Z pid=42 event=start version=1.0.3 packaged=true exitCode=0",
    );
  });

  it("quotes values with spaces and keeps one line", () => {
    const line = formatLine("render-process-gone", { reason: "clean exit\nsecond" }, meta);
    expect(line).toBe('2026-01-02T03:04:05.000Z pid=42 event=render-process-gone reason="clean exit second"');
    expect(line.includes("\n")).toBe(false);
  });

  it("sanitizes values and keys", () => {
    const line = formatLine("uncaught-exception", { message: "ENOENT: open 'C:\\Users\\Lars Larsen\\x.pdf'", "bad key": 1 }, meta);
    expect(line).not.toMatch(/Lars|x\.pdf/);
    expect(line).toContain(REMOVED);
    expect(line).toContain("bad_key=1");
  });
});

describe("sanitize", () => {
  it("removes Windows drive paths, quoted and unquoted, also with spaces", () => {
    expect(sanitize("open 'C:\\Users\\Lars Larsen\\Docs\\kontrakt.pdf' failed")).toBe(`open '${REMOVED}' failed`);
    expect(sanitize("rename D:/Data/a b.pdf")).toBe(`rename ${REMOVED}`);
    expect(sanitize('at "C:\\Program Files\\Bjorstrup-PDF\\resources\\app.asar"')).toBe(`at "${REMOVED}"`);
  });

  it("removes UNC paths", () => {
    expect(sanitize("EPERM \\\\server\\share\\Lars\\x.pdf")).toBe(`EPERM ${REMOVED}`);
    expect(sanitize("long \\\\?\\C:\\very\\long")).toBe(`long ${REMOVED}`);
  });

  it("removes posix paths and file URLs but keeps https URLs", () => {
    expect(sanitize("ENOENT: /home/lars/Dokumenter/a.pdf missing")).toBe(`ENOENT: ${REMOVED} missing`);
    expect(sanitize("loading file:///C:/Users/lars/a.pdf")).toBe(`loading ${REMOVED}`);
    expect(sanitize("feed https://updates.example.com/folio/ down")).toBe("feed https://updates.example.com/folio/ down");
  });

  it("removes e-mail addresses and bare document file names", () => {
    expect(sanitize("user lars.larsen@example.dk failed")).toBe(`user ${REMOVED} failed`);
    expect(sanitize("could not parse kontrakt 2026.pdf")).not.toContain("2026.pdf");
  });

  it("keeps ordinary messages and truncates to 300 characters", () => {
    expect(sanitize("TypeError: Cannot read properties of null")).toBe("TypeError: Cannot read properties of null");
    expect(sanitize("x".repeat(1000)).length).toBe(MAX_TEXT_LENGTH);
  });
});

describe("errorSummary", () => {
  it("uses name and message only", () => {
    const err = new TypeError("boom");
    expect(errorSummary(err)).toBe("TypeError: boom");
    expect(errorSummary("plain")).toBe("plain");
    expect(errorSummary({ secret: "C:\\x" })).toBe("[object Object]");
  });
});

describe("rotation", () => {
  class FakeFs implements LogFs {
    files = new Map<string, string>();
    size(file: string): number | null {
      const f = this.files.get(file);
      return f === undefined ? null : Buffer.byteLength(f);
    }
    rename(from: string, to: string): void {
      this.files.set(to, this.files.get(from) ?? "");
      this.files.delete(from);
    }
    remove(file: string): void {
      this.files.delete(file);
    }
    append(file: string, text: string): void {
      this.files.set(file, (this.files.get(file) ?? "") + text);
    }
  }

  it("rotates only above 256 KB", () => {
    expect(START_LOG_MAX_BYTES).toBe(262_144);
    expect(shouldRotate(null)).toBe(false);
    expect(shouldRotate(START_LOG_MAX_BYTES)).toBe(false);
    expect(shouldRotate(START_LOG_MAX_BYTES + 1)).toBe(true);
    expect(rotatedPath("/logs/start.log")).toBe("/logs/start.log.1");
  });

  it("renames the full log to .1 (overwriting the older one) before appending", () => {
    const fs = new FakeFs();
    fs.files.set("start.log", "a".repeat(START_LOG_MAX_BYTES + 10));
    fs.files.set("start.log.1", "old");
    appendLogLine(fs, "start.log", "new line");
    expect(fs.files.get("start.log")).toBe("new line\n");
    expect(fs.files.get("start.log.1")?.length).toBe(START_LOG_MAX_BYTES + 10);
  });

  it("appends without rotating while small", () => {
    const fs = new FakeFs();
    appendLogLine(fs, "start.log", "one");
    appendLogLine(fs, "start.log", "two\n");
    expect(fs.files.get("start.log")).toBe("one\ntwo\n");
    expect(fs.files.has("start.log.1")).toBe(false);
  });
});
