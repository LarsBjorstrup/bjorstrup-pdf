// app:// protocol registration and handler (serves dist/ from a stable secure origin).
import { protocol } from "electron";
import { readFile } from "node:fs/promises";
import { APP_SCHEME, mimeTypeFor, resolveAppAssetPath } from "./protocolCore";

/** Must run before app "ready". */
export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true },
    },
  ]);
}

export function handleAppProtocol(distDir: string): void {
  protocol.handle(APP_SCHEME, async (request) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response(null, { status: 405 });
    }
    const filePath = resolveAppAssetPath(distDir, request.url);
    if (!filePath) return new Response("Not found", { status: 404 });
    try {
      const data = await readFile(filePath);
      return new Response(request.method === "HEAD" ? null : new Uint8Array(data), {
        status: 200,
        headers: {
          "content-type": mimeTypeFor(filePath),
          "x-content-type-options": "nosniff",
          "cache-control": "no-cache",
        },
      });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });
}
