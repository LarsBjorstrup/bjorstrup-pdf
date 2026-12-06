import { describe, it, expect } from "vitest";
import {
  decideStartup,
  sanitizeRotation,
  sanitizeScale,
  sanitizeSession,
  samePath,
  sessionForLibrary,
  type SessionState,
} from "../../src/lib/session";

const session: SessionState = {
  path: "C:\\Docs\\a.pdf",
  page: 5,
  scale: 1.25,
  rotation: 90,
  scrollTop: 100,
  scrollLeft: 4,
  sidebarOpen: true,
  spread: false,
  documentOpen: true,
};

describe("decideStartup", () => {
  it("launch file wins and restores its own session view", () => {
    const d = decideStartup({ launchFile: "c:/docs/A.pdf", session });
    expect(d).toEqual({
      kind: "open",
      path: "c:/docs/A.pdf",
      source: "launch",
      view: { page: 5, scale: 1.25, rotation: 90, scrollTop: 100, scrollLeft: 4 },
      viewSource: "session",
    });
  });

  it("launch file of another document uses its recent entry, not the session", () => {
    const d = decideStartup({
      launchFile: "C:\\Docs\\b.pdf",
      session,
      recent: [{ path: "C:\\Docs\\b.pdf", page: 3, scale: "page-fit", rotation: 180 }],
    });
    expect(d.kind).toBe("open");
    if (d.kind !== "open") return;
    expect(d.path).toBe("C:\\Docs\\b.pdf");
    expect(d.viewSource).toBe("recent");
    expect(d.view).toEqual({ page: 3, scale: "page-fit", rotation: 180, scrollTop: 0, scrollLeft: 0 });
  });

  it("launch file without any stored state opens with defaults", () => {
    const d = decideStartup({ launchFile: "/home/u/x.pdf", session: null });
    expect(d).toEqual({ kind: "open", path: "/home/u/x.pdf", source: "launch", view: null, viewSource: "none" });
  });

  it("reopens the last document when it was open", () => {
    const d = decideStartup({ launchFile: null, session });
    expect(d.kind === "open" && d.source === "session" && d.path === session.path).toBe(true);
  });

  it("shows the library when the user had returned to it", () => {
    expect(decideStartup({ launchFile: null, session: sessionForLibrary(session) })).toEqual({ kind: "library" });
  });

  it("shows the library without a session or path", () => {
    expect(decideStartup({ launchFile: null, session: null })).toEqual({ kind: "library" });
    expect(decideStartup({ launchFile: null, session: { ...session, path: null } })).toEqual({ kind: "library" });
  });
});

describe("session helpers", () => {
  it("sessionForLibrary only clears documentOpen", () => {
    expect(sessionForLibrary(session)).toEqual({ ...session, documentOpen: false });
  });

  it("samePath is case-insensitive only for Windows paths", () => {
    expect(samePath("C:\\A.pdf", "c:/a.PDF")).toBe(true);
    expect(samePath("/a/A.pdf", "/a/a.pdf")).toBe(false);
    expect(samePath(null, "/a.pdf")).toBe(false);
  });

  it("sanitizeSession repairs stored data", () => {
    expect(sanitizeSession(null)).toBeNull();
    expect(sanitizeSession("x")).toBeNull();
    expect(sanitizeSession({ documentOpen: true, page: -3, scale: "huge", rotation: 45 })).toEqual({
      path: null,
      page: 1,
      scale: "page-width",
      rotation: 90,
      scrollTop: 0,
      scrollLeft: 0,
      sidebarOpen: true,
      spread: false,
      documentOpen: false,
    });
    expect(sanitizeSession(session)).toEqual(session);
  });

  it("normalizes rotation and scale", () => {
    expect(sanitizeRotation(-90)).toBe(270);
    expect(sanitizeRotation(450)).toBe(90);
    expect(sanitizeRotation("90")).toBe(0);
    expect(sanitizeScale(50)).toBe(10);
    expect(sanitizeScale("auto")).toBe("auto");
    expect(sanitizeScale(Number.NaN)).toBe("page-width");
  });
});
