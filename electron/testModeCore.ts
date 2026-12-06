/** Ren logik for testkroge (ingen Electron-import; enhedstestet). */
export type TestEnv = { readonly [key: string]: string | undefined };

/**
 * Byggeflag, som kun sættes ved kompilering af testbygningen (esbuild define).
 * I produktbygningen og i enhedstest er det udefineret.
 */
declare const __BJPDF_TEST_BUILD__: boolean | undefined;

/** Sand kun i den særskilte testbygning, hvor flaget er bagt ind ved kompilering. */
export function isCompiledTestBuild(): boolean {
  return typeof __BJPDF_TEST_BUILD__ !== "undefined" && __BJPDF_TEST_BUILD__ === true;
}

/**
 * Testkroge, gem-dialog-genvej og udviklerværktøjer i den pakkede produktapp er slået fra,
 * også hvis BJPDF_TEST=1 er sat i miljøet (F2). Kun upakket kørsel (udvikling/e2e),
 * eller den særskilte testbygning hvor krogene er slået til med byggeflaget.
 */
export function allowTestHooks(isPackaged: boolean, env: TestEnv = process.env, compiledTestBuild = isCompiledTestBuild()): boolean {
  if (compiledTestBuild) return true;
  return !isPackaged && env.BJPDF_TEST === "1";
}

export function testSavePath(isPackaged: boolean, env: TestEnv = process.env, compiledTestBuild = isCompiledTestBuild()): string | undefined {
  if (!allowTestHooks(isPackaged, env, compiledTestBuild)) return undefined;
  const p = env.BJPDF_TEST_SAVE_PATH;
  return p && p.length > 0 ? p : undefined;
}

/** N7: argumenter, der åbner for fjernfejlfinding (Chromium DevTools-protokol eller Node-inspektør). */
const DEBUG_SWITCH_PREFIXES = [
  "--remote-debugging-port",
  "--remote-debugging-pipe",
  "--remote-debugging-address",
  "--inspect",
  "--inspect-brk",
  "--inspect-port",
  "--inspect-publish-uid",
  "--remote-allow-origins",
] as const;

/**
 * N7: sand, hvis et argument begynder med en fejlfindingskontakt (med eller uden "=værdi",
 * uanset store/små bogstaver). Præfiks-match, så også varianter som --inspect-brk-node afvises.
 */
export function hasDebugSwitch(argv: readonly unknown[]): boolean {
  return argv.some((raw) => {
    if (typeof raw !== "string") return false;
    const arg = raw.trim().toLowerCase();
    return DEBUG_SWITCH_PREFIXES.some((prefix) => arg.startsWith(prefix));
  });
}
