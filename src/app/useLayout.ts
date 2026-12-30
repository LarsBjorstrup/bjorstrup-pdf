import { useCallback, useState, type MutableRefObject, type RefObject } from "react";
import type { CssVars } from "../components/Splitter";
import { useStableCallback } from "../hooks/useStableCallback";
import { useWindowWidth } from "../hooks/useWindowWidth";
import { setPref } from "../lib/db";
import { LIBRARY_SPLIT, MIN_CONTENT_WIDTH, SIDEBAR_SPLIT, clampWidth, maxWidthFor, type SplitState } from "../lib/splitter";
import type { UiFontSize } from "../shared/api";

interface LayoutInput {
  containerRef: RefObject<HTMLDivElement | null>;
  sidebarRef: MutableRefObject<boolean>;
  docOpen: boolean;
  searchOpen: boolean;
  uiFontSize: UiFontSize;
  initialSidebarWidth: number;
  initialLibraryListWidth: number;
  initialLibraryListOpen: boolean;
  scheduleSession: () => void;
  flushSession: (documentOpen: boolean) => Promise<void>;
}

export function useLayout({
  containerRef, sidebarRef, docOpen, searchOpen, uiFontSize,
  initialSidebarWidth, initialLibraryListWidth, initialLibraryListOpen,
  scheduleSession, flushSession,
}: LayoutInput) {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(initialSidebarWidth);
  const [libraryListWidth, setLibraryListWidth] = useState(initialLibraryListWidth);
  const [libraryListOpen, setLibraryListOpen] = useState(initialLibraryListOpen);
  const windowWidth = useWindowWidth();

  // Søgepanelet står i rækken over 900 px (samme formel som .search-panel i design.css: min(16rem, 34vw)).
  const searchReserve = docOpen && searchOpen && windowWidth > 900 ? Math.min(uiFontSize * 16, windowWidth * 0.34) : 0;
  const sidebarMax = maxWidthFor(windowWidth, SIDEBAR_SPLIT, MIN_CONTENT_WIDTH + searchReserve);
  const sidebarW = clampWidth(sidebarWidth, SIDEBAR_SPLIT.min, sidebarMax);
  const libraryMax = maxWidthFor(windowWidth, LIBRARY_SPLIT);
  const libraryW = clampWidth(libraryListWidth, LIBRARY_SPLIT.min, libraryMax);
  const workspaceStyle: CssVars = { "--sidebar-w": `${sidebarW}px` };

  const setSidebar = useCallback((open: boolean): void => {
    sidebarRef.current = open;
    setSidebarOpen(open);
  }, [sidebarRef]);

  const toggleSidebar = useStableCallback(() => {
    setSidebar(!sidebarRef.current);
    scheduleSession();
  });

  // v1.12: skillelinjen ved miniaturerne. Sammenfoldet = sidebarOpen false (samme tilstand som knappen og Ctrl+B).
  const changeSidebarSplit = useStableCallback((s: SplitState) => {
    setSidebarWidth(s.width);
    if (s.open !== sidebarRef.current) setSidebar(s.open);
  });

  const commitSidebarSplit = useStableCallback((s: SplitState) => {
    changeSidebarSplit(s);
    void setPref("sidebarWidth", s.width);
    void flushSession(true); // sidebarOpen gemmes i sessionen som hidtil, men straks
  });

  // Under træk holdes visningens bredde fast, så pdf.js kun skalerer om én gang (ved slip) via sin ResizeObserver (jf. E10).
  const freezeViewer = useStableCallback(() => {
    const el = containerRef.current;
    if (el) el.style.width = `${el.getBoundingClientRect().width}px`;
  });

  const releaseViewer = useStableCallback(() => {
    const el = containerRef.current;
    if (el) el.style.width = "";
  });

  const changeLibrarySplit = useStableCallback((s: SplitState) => {
    setLibraryListWidth(s.width);
    setLibraryListOpen(s.open);
  });

  const commitLibrarySplit = useStableCallback((s: SplitState) => {
    changeLibrarySplit(s);
    void setPref("libraryListWidth", s.width);
    void setPref("libraryListOpen", s.open);
  });

  return {
    sidebarOpen, setSidebar, toggleSidebar,
    sidebarMax, sidebarW, libraryListOpen, libraryMax, libraryW, workspaceStyle,
    changeSidebarSplit, commitSidebarSplit, freezeViewer, releaseViewer, changeLibrarySplit, commitLibrarySplit,
  };
}
