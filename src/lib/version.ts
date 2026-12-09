/** Lars' versionsnavn vX.YY: programversion 1.0.8 vises som 1.08 (1.0.10 som 1.10, 1.0.11 som 1.11). Andre former vises uændret. */
export function displayVersion(v: string): string {
  const m = /^(\d+)\.0\.(\d+)$/.exec(v.trim());
  return m ? `${m[1]}.${m[2].padStart(2, "0")}` : v;
}
