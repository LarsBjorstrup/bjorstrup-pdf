// Compiles the Electron main and preload scripts to CommonJS with esbuild.
import * as esbuild from "esbuild";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Shared options, also used by scripts/dev.mjs in watch mode. */
export function electronBuildOptions() {
  return {
    absWorkingDir: root,
    entryPoints: { main: "electron/main.ts", preload: "electron/preload.ts" },
    outdir: "dist-electron",
    outExtension: { ".js": ".cjs" },
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    tsconfig: "tsconfig.node.json",
    // electron is provided by the runtime; electron-updater ships in node_modules.
    // The sandboxed preload only requires "electron".
    external: ["electron", "electron-updater"],
    sourcemap: true,
    legalComments: "none",
    logLevel: "info",
  };
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  await esbuild.build(electronBuildOptions());
}
