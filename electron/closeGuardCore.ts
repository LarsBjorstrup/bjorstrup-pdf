// v1.09 (E9): lukkevagt. Hovedprocessen afgør aldrig selv, om der er ugemte ændringer; den spørger siden
// ved hver lukning og venter på svar. Ren logik uden Electron-import; enhedstestet i tests/unit/closeGuard.test.ts.

import type { CloseReason, CloseRequest } from "../src/shared/api";

export interface CloseGuardDeps {
  /** Send anmodningen til siden (folio:close-requested). */
  send(request: CloseRequest): void;
  /** Bring vinduet frem (siden viser nu «Save changes to …»). */
  focus(): void;
  /**
   * Lukningen er sat i bero (siden viser sin dialog) eller opgivet (Cancel, «Keep open»). En igangværende
   * app.quit() er dermed afbrudt (Opus-fund: «quitting» skal nulstilles her, ikke før).
   */
  interrupted(): void;
  /** Gennemfør lukning/opdatering: siden har sagt «ingen ugemte ændringer», eller brugeren har valgt. */
  proceed(reason: CloseReason): void;
  /**
   * Sikkerhedsnet: siden svarede ikke i tide. Spørg brugeren i hovedprocessen. true = luk/opdatér alligevel.
   * Afbrydes `signal`, fordi siden alligevel svarede, er svaret ligegyldigt.
   */
  askUser(signal: AbortSignal, reason: CloseReason): Promise<boolean>;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

interface Pending {
  id: number;
  reason: CloseReason;
  /** Siden har svaret «ugemt» og viser selv dialogen. */
  answered: boolean;
  timer: unknown;
  abort: AbortController | null;
}

export const CLOSE_ANSWER_TIMEOUT_MS = 5000;

export class CloseGuard {
  private seq = 0;
  private pending: Pending | null = null;

  constructor(
    private readonly deps: CloseGuardDeps,
    private readonly timeoutMs: number = CLOSE_ANSWER_TIMEOUT_MS,
  ) {}

  /** Den åbne anmodning (til log og test). */
  get current(): CloseRequest | null {
    return this.pending ? { id: this.pending.id, reason: this.pending.reason } : null;
  }

  /**
   * Start en lukkeanmodning. Er der allerede en åben, overskrives den ikke (rettelse af pendingClose-
   * overskrivning). Har siden allerede svaret «ugemt», sendes samme anmodning igen med nyt sikkerhedsnet,
   * så siden viser dialogen igen, hvis den er forsvundet, og vinduet aldrig bliver umuligt at lukke.
   */
  request(reason: CloseReason): void {
    const open = this.pending;
    if (open) {
      if (open.answered && open.timer === null && open.abort === null) {
        open.answered = false;
        open.timer = this.deps.setTimer(() => void this.timedOut(open), this.timeoutMs);
        this.deps.send({ id: open.id, reason: open.reason });
      }
      return;
    }
    const id = ++this.seq;
    const p: Pending = { id, reason, answered: false, timer: null, abort: null };
    p.timer = this.deps.setTimer(() => void this.timedOut(p), this.timeoutMs);
    this.pending = p;
    this.deps.send({ id, reason });
  }

  /**
   * Sidens svar. dirty=false: luk/opdatér straks. dirty=true: siden viser «Save changes to …».
   * Returnerer true, hvis anmodningen stadig er åben (så må siden vise sin dialog).
   */
  answer(id: number, dirty: boolean): boolean {
    const p = this.pending;
    if (!p || p.id !== id || p.answered) return false;
    this.stopWaiting(p);
    if (!dirty) {
      this.finish(p, true);
      return true;
    }
    p.answered = true;
    this.deps.interrupted();
    this.deps.focus();
    return true;
  }

  /** Brugeren valgte Save (gemt) eller Don't save i siden. */
  confirm(id: number): void {
    const p = this.pending;
    if (p && p.id === id) this.finish(p, true);
  }

  /** Brugeren valgte Cancel i siden. */
  cancel(id: number): void {
    const p = this.pending;
    if (p && p.id === id) this.finish(p, false);
  }

  /** Siden er genindlæst eller væk: der er ingen tilstand at vente på. */
  reset(): void {
    const p = this.pending;
    if (p) {
      this.stopWaiting(p);
      this.pending = null;
    }
  }

  private async timedOut(p: Pending): Promise<void> {
    if (this.pending !== p || p.answered) return;
    p.timer = null;
    const abort = new AbortController();
    p.abort = abort;
    let closeAnyway = false;
    try {
      closeAnyway = await this.deps.askUser(abort.signal, p.reason);
    } catch {
      closeAnyway = false;
    }
    if (abort.signal.aborted || this.pending !== p) return; // siden nåede at svare, eller anmodningen er afsluttet
    p.abort = null;
    this.finish(p, closeAnyway);
  }

  private stopWaiting(p: Pending): void {
    if (p.timer !== null) this.deps.clearTimer(p.timer);
    p.timer = null;
    if (p.abort) p.abort.abort();
    p.abort = null;
  }

  private finish(p: Pending, proceed: boolean): void {
    this.stopWaiting(p);
    this.pending = null;
    if (proceed) this.deps.proceed(p.reason);
    else this.deps.interrupted();
  }
}
