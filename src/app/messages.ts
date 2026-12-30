import { basename } from "../lib/format";

export function prepareFailedText(err: unknown): string {
  return `The document could not be prepared for saving${err instanceof Error ? `: ${err.message}` : "."}`;
}

export function savedText(path: string, isDesktop: boolean): string {
  return isDesktop ? `Saved to ${basename(path)}` : `Downloaded ${path}`;
}

export function exportedText(path: string, isDesktop: boolean): string {
  return isDesktop ? `Exported a copy to ${basename(path)}` : `Downloaded ${path}`;
}

export function pendingTextNotice(opts: {
  skipped: boolean;
  open: boolean;
  paused: boolean;
  waiting: boolean;
  why?: string | null;
}): string {
  const head = opts.skipped ? "Filen er ikke skrevet igen" : "Filen er gemt";
  if (opts.open) {
    return head + ", men teksten i redigeringsfeltet er ikke lagt ind" + (opts.why ? " (" + opts.why + ")" : "") + ". Ret den, eller tryk Esc.";
  }
  if (opts.paused) {
    return head + ", men husket tekst fra redigeringsfeltet er ikke med. Vælg Vælg eller forlad Rediger for at se teksten igen.";
  }
  if (opts.waiting) {
    return head + ", men husket tekst til et afsnit er ikke med. Vis siden med afsnittet for at se teksten, eller forlad Rediger for at få den i udklipsholderen.";
  }
  return head + ", men husket tekst til et afsnit, der ikke findes mere, er ikke med. Fortryd kan bringe afsnittet tilbage; ellers får du teksten i udklipsholderen, når du forlader Rediger.";
}
