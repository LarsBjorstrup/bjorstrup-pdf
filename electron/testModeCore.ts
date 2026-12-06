/** Ren logik for testkroge (ingen Electron-import; enhedstestet). */
export type TestEnv = { readonly [key: string]: string | undefined };

/**
 * Testkroge, gem-dialog-genvej og udviklerværktøjer i den pakkede app er slået fra,
 * også hvis BJPDF_TEST=1 er sat i miljøet (F2). Kun upakket kørsel (udvikling/e2e).
 */
export function allowTestHooks(isPackaged: boolean, env: TestEnv = process.env): boolean {
  return !isPackaged && env.BJPDF_TEST === "1";
}

export function testSavePath(isPackaged: boolean, env: TestEnv = process.env): string | undefined {
  if (!allowTestHooks(isPackaged, env)) return undefined;
  const p = env.BJPDF_TEST_SAVE_PATH;
  return p && p.length > 0 ? p : undefined;
}
