export type SaveGrantMode = "save" | "saveAs" | "export";

/**
 * Styrer hvilke filstier renderer-processen må skrive til:
 * - «save» (overskriv) må kun skrive til en PDF, Bjorstrup-PDF selv har åbnet eller gemt som.
 * - «saveAs» og «export» kræver en engangstilladelse fra gem-dialogen.
 */
export class FileGrants {
  private readonly dialogGrants = new Set<string>();
  private readonly docPaths = new Set<string>();
  private readonly caseInsensitive: boolean;

  constructor(platform: NodeJS.Platform = process.platform) {
    this.caseInsensitive = platform === "win32";
  }

  private key(p: string): string {
    return this.caseInsensitive ? p.toLowerCase() : p;
  }

  recordDoc(p: string): void {
    this.docPaths.add(this.key(p));
  }

  grantDialog(p: string): void {
    this.dialogGrants.add(this.key(p));
  }

  consumeSaveGrant(p: string, mode: SaveGrantMode, testBypass = false): boolean {
    if (testBypass) return true;
    const k = this.key(p);
    return mode === "save" ? this.docPaths.has(k) : this.dialogGrants.delete(k);
  }
}
