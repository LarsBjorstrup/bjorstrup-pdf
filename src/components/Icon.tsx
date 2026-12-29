import appIconUrl from "../../build/icon.png";
import type { ButtonHTMLAttributes } from "react";

const PATHS = {
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  save: "M5 4h11l3 3v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1zM8 4v5h7V4M8 20v-6h8v6",
  sidebar: "M4 5h16v14H4zM9 5v14",
  minus: "M6 12h12",
  plus: "M12 6v12M6 12h12",
  rotate: "M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6",
  spread: "M3 6h8v13H3zM13 6h8v13h-8z",
  cursor: "M6 4l12 7-5.5 1.5L10 18z",
  highlight: "M14 4l6 6-8 8H6v-6zM4 21h16",
  pen: "M3 17c3-6 5-6 7-2s4 4 6-1 3-6 5-4",
  text: "M5 6h14M12 6v13M9 19h6",
  sign: "M3 17c2-5 4-9 6-9s-1 8 1 8 3-5 5-5 1 4 3 4 2-1 3-2M3 21h18",
  undo: "M9 5L4 10l5 5M4 10h10a5 5 0 0 1 0 10h-3",
  redo: "M15 5l5 5-5 5M20 10H10a5 5 0 0 0 0 10h3",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4",
  moon: "M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
  contrast: "M12 3a9 9 0 1 0 0 18zM12 3a9 9 0 0 1 0 18",
  expand: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
  print: "M7 9V4h10v5M7 17H5a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-2M7 14h10v6H7z",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  chevronDown: "M7 10l5 5 5-5",
  chevronUp: "M6 15l6-6 6 6",
  chevronLeft: "M15 6l-6 6 6 6",
  chevronRight: "M9 6l6 6-6 6",
  close: "M6 6l12 12M18 6L6 18",
  info: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v6M12 7.5h.01",
  keyboard: "M3 7h18v10H3zM7 11h.01M11 11h.01M15 11h.01M8 14h8",
  export: "M12 4v11M8 8l4-4 4 4M5 14v5h14v-5",
  library: "M4 4h5v16H4zM11 4h4v16h-4zM17.5 5l3 .8-3.5 14.2-3-.8",
  file: "M6 3h8l4 4v14H6zM14 3v4h4",
  check: "M5 12l5 5 9-10",
  "edit-content": "M4 20l1-4L15.5 5.5l3 3L8 19zM13.5 7.5l3 3M13 20h7",
  image: "M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM21 15l-5-5L5 19",
  trash: "M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3",
  // v1.25: kors af fire pile = «Vælg og flyt».
  move: "M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3",
  replaceImage: "M4 5h11a1 1 0 0 1 1 1v5M4 5a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-2M4 16l4-4 3 3 2-2M17 7l3 3-3 3M20 10h-6",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  const dots = name === "more";
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={dots ? 3 : 1.5}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}

interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  icon: IconName;
  label: string;
  shortcut?: string;
  /** Renders aria-pressed (toggle / tool buttons). */
  active?: boolean;
  showLabel?: boolean;
}

export function IconButton({ icon, label, shortcut, active, showLabel, className = "", ...rest }: IconButtonProps) {
  return (
    <button
      type="button"
      className={`icon-btn${active ? " is-active" : ""}${showLabel ? " with-label" : ""} ${className}`}
      aria-label={label}
      aria-pressed={active}
      aria-keyshortcuts={shortcut}
      title={shortcut ? `${label} (${shortcut})` : label}
      {...rest}
    >
      <Icon name={icon} />
      {showLabel && <span className="btn-label">{label}</span>}
    </button>
  );
}

/**
 * v1.26 (D13): Bjorstrup-PDF's mærke inde i appen er selve programikonet build/icon.png
 * (rødt ark med hvidt foldet hjørne og Lars' briller), så form, proportioner og farver altid
 * er de samme som programikonet, også hvis ikonet senere får en mørkere rød eller en gradient.
 * build/icon.png er den ene kilde: logoet her viser den direkte, og build/icon.ico laves ud fra
 * den med scripts/make-icon-ico.py. Billedet bundtes af Vite (egen fil under 'self', tilladt af CSP).
 */
export function Logo({ size = 18 }: { size?: number }) {
  return (
    <img
      className="brand-mark"
      src={appIconUrl}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      draggable={false}
    />
  );
}
