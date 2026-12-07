// v1.09 (E9): lukkevagten i hovedprocessen (electron/closeGuardCore.ts).
import { describe, it, expect } from "vitest";
import { CloseGuard, CLOSE_ANSWER_TIMEOUT_MS, type CloseGuardDeps } from "../../electron/closeGuardCore";
import type { CloseReason, CloseRequest } from "../../src/shared/api";

function harness(askAnswer: boolean | "hang" = false) {
  const sent: CloseRequest[] = [];
  const proceeded: CloseReason[] = [];
  let focus = 0;
  let interrupted = 0;
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let nextTimer = 1;
  const asks: AbortSignal[] = [];
  let resolveAsk: ((v: boolean) => void) | null = null;
  const deps: CloseGuardDeps = {
    send: (r) => sent.push(r),
    focus: () => { focus++; },
    interrupted: () => { interrupted++; },
    proceed: (r) => proceeded.push(r),
    askUser: (signal) => {
      asks.push(signal);
      if (askAnswer === "hang") return new Promise<boolean>((r) => { resolveAsk = r; });
      return Promise.resolve(askAnswer);
    },
    setTimer: (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, ms }); return id; },
    clearTimer: (h) => { timers.delete(h as number); },
  };
  const guard = new CloseGuard(deps);
  const fireTimers = async () => {
    for (const [id, t] of [...timers]) { timers.delete(id); t.fn(); }
    await new Promise((r) => setTimeout(r, 0));
  };
  return { guard, sent, proceeded, timers, asks, fireTimers, focusCount: () => focus, interruptedCount: () => interrupted, resolveAsk: (v: boolean) => resolveAsk?.(v) };
}

describe("CloseGuard (v1.09, E9)", () => {
  it("spørger altid siden med et entydigt id og lukker ikke selv", () => {
    const h = harness();
    h.guard.request("close");
    expect(h.sent).toEqual([{ id: 1, reason: "close" }]);
    expect(h.proceeded).toEqual([]);
    expect([...h.timers.values()][0].ms).toBe(CLOSE_ANSWER_TIMEOUT_MS);
  });

  it("ingen ugemte ændringer: lukker straks uden at bringe vinduet frem", () => {
    const h = harness();
    h.guard.request("close");
    expect(h.guard.answer(1, false)).toBe(true);
    expect(h.proceeded).toEqual(["close"]);
    expect(h.focusCount()).toBe(0);
    expect(h.timers.size).toBe(0);
    expect(h.guard.current).toBeNull();
  });

  it("ugemte ændringer: venter på brugerens valg; Cancel lukker ikke, næste lukning får nyt id", () => {
    const h = harness();
    h.guard.request("close");
    expect(h.guard.answer(1, true)).toBe(true);
    expect(h.focusCount()).toBe(1);
    expect(h.proceeded).toEqual([]);
    expect(h.timers.size).toBe(0); // siden har svaret: sikkerhedsnettet er stoppet
    h.guard.cancel(1);
    expect(h.proceeded).toEqual([]);
    h.guard.request("close");
    expect(h.sent.at(-1)).toEqual({ id: 2, reason: "close" });
    h.guard.confirm(2);
    expect(h.proceeded).toEqual(["close"]);
  });

  it("en åben anmodning overskrives ikke (pendingClose-rettelsen): «update» oven i «close» sender samme anmodning igen", () => {
    const h = harness();
    h.guard.request("close");
    h.guard.answer(1, true);
    expect(h.interruptedCount()).toBe(1); // siden viser dialogen: en igangværende app.quit() er afbrudt
    h.guard.request("update");
    expect(h.sent).toEqual([{ id: 1, reason: "close" }, { id: 1, reason: "close" }]);
    expect(h.guard.current).toEqual({ id: 1, reason: "close" });
    expect(h.timers.size).toBe(1); // nyt sikkerhedsnet, hvis siden har mistet dialogen eller hænger
    expect(h.guard.answer(1, true)).toBe(true); // siden viser dialogen igen
    expect(h.timers.size).toBe(0);
    h.guard.confirm(1);
    expect(h.proceeded).toEqual(["close"]);
  });

  it("ny lukning, mens siden endnu ikke har svaret, sender intet og fokuserer ikke", () => {
    const h = harness();
    h.guard.request("close");
    h.guard.request("close");
    expect(h.sent).toHaveLength(1);
    expect(h.focusCount()).toBe(0);
    expect(h.timers.size).toBe(1);
  });

  it("ren app.quit(): «quitting» nulstilles ikke (interrupted kaldes ikke); Cancel nulstiller", () => {
    const h = harness();
    h.guard.request("close");
    h.guard.answer(1, false);
    expect(h.interruptedCount()).toBe(0);
    h.guard.request("close");
    h.guard.cancel(2);
    expect(h.interruptedCount()).toBe(1);
  });

  it("forældede eller forkerte id'er ignoreres", () => {
    const h = harness();
    h.guard.request("update");
    expect(h.guard.answer(7, false)).toBe(false);
    h.guard.confirm(7);
    h.guard.cancel(7);
    expect(h.proceeded).toEqual([]);
    expect(h.guard.answer(1, true)).toBe(true);
    expect(h.guard.answer(1, false)).toBe(false); // andet svar på samme besvarede anmodning ignoreres
    h.guard.confirm(1);
    expect(h.proceeded).toEqual(["update"]);
    h.guard.confirm(1);
    expect(h.proceeded).toEqual(["update"]);
  });

  it("sikkerhedsnet: siden svarer ikke -> brugeren spørges; «Keep open» lukker ikke", async () => {
    const h = harness(false);
    h.guard.request("close");
    await h.fireTimers();
    expect(h.asks).toHaveLength(1);
    expect(h.interruptedCount()).toBe(1);
    expect(h.proceeded).toEqual([]);
    expect(h.guard.current).toBeNull();
    expect(h.guard.answer(1, false)).toBe(false); // sent svar efter «Keep open» lukker ikke
    expect(h.proceeded).toEqual([]);
  });

  it("sikkerhedsnet: «Close anyway» lukker", async () => {
    const h = harness(true);
    h.guard.request("update");
    await h.fireTimers();
    expect(h.proceeded).toEqual(["update"]);
  });

  it("sikkerhedsnet: svarer siden, mens systemdialogen er åben, lukkes systemdialogen og sidens svar gælder", async () => {
    const h = harness("hang");
    h.guard.request("close");
    await h.fireTimers();
    expect(h.asks).toHaveLength(1);
    expect(h.guard.answer(1, true)).toBe(true);
    expect(h.asks[0].aborted).toBe(true);
    h.resolveAsk(true); // systemdialogen lukkes som afbrudt; dens svar må ikke lukke vinduet
    await new Promise((r) => setTimeout(r, 0));
    expect(h.proceeded).toEqual([]);
    h.guard.confirm(1);
    expect(h.proceeded).toEqual(["close"]);
  });

  it("reset (genindlæsning/nedbrud) rydder den åbne anmodning og sikkerhedsnettet", async () => {
    const h = harness(true);
    h.guard.request("close");
    h.guard.reset();
    expect(h.timers.size).toBe(0);
    await h.fireTimers();
    expect(h.asks).toHaveLength(0);
    expect(h.guard.answer(1, false)).toBe(false);
    expect(h.proceeded).toEqual([]);
  });
});
