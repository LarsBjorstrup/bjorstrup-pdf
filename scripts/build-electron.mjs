// Compiles the Electron main and preload scripts to CommonJS with esbuild.
import * as esbuild from "esbuild";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Shared options, also used by scripts/dev.mjs in watch mode. */
export function electronBuildOptions({ testBuild = false } = {}) {
  return {
    absWorkingDir: root,
    entryPoints: { main: "electron/main.ts", preload: "electron/preload.ts", },
    outdir: testBuild ? "dist-electron-test" : "dist-electron",
    // v1.26: produktbygningen får flaget false, så esbuild fjerner testbygningens kode og dens stier.
    define: {
      __BJPDF_TEST_BUILD__: testBuild ? "true" : "false",
      // The module worker is embedded as source, so it never has to be loaded from inside app.asar.
      __BJPDF_MODULE_WORKER__: JSON.stringify(esbuild.buildSync({
        absWorkingDir: root, entryPoints: ["electron/modules/worker.ts"], bundle: true, write: false,
        platform: "node", format: "cjs", target: "node22", minify: !testBuild, legalComments: "none",
      }).outputFiles[0].text),
    },
    outExtension: { ".js": ".cjs" },
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    tsconfig: "tsconfig.node.json",
    // electron is provided by the runtime; electron-updater ships in node_modules.
    // The sandboxed preload only requires "electron".
    external: ["electron", "electron-updater"],
    // v1.26: ingen kildekort i produktet (de rummer kildekode og kommentarer).
    sourcemap: testBuild,
    legalComments: "none",
    logLevel: "info",
  };
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  // Gamle .map-filer fra tidligere bygninger må ikke blive liggende.
  rmSync(path.join(root, "dist-electron"), { recursive: true, force: true });
  await esbuild.build(electronBuildOptions());
}
