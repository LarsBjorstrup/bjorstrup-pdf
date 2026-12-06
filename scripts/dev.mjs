// Development runner: Vite dev server + esbuild watch of electron/ + Electron process.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { createServer } from "vite";
import { electronBuildOptions } from "./build-electron.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
/** In Node, require("electron") resolves to the path of the Electron binary. */
const electronBinary = require("electron");

const server = await createServer({ root, configFile: path.join(root, "vite.config.ts") });
await server.listen();
const devUrl = server.resolvedUrls?.local[0];
if (!devUrl) {
  console.error("Vite did not report a local URL.");
  await server.close();
  process.exit(1);
}
server.printUrls();

let child = null;
let restarting = false;
let stopping = false;

function startElectron() {
  const env = { ...process.env, VITE_DEV_SERVER_URL: devUrl };
  delete env.ELECTRON_RUN_AS_NODE;
  child = spawn(electronBinary, ["."], { cwd: root, stdio: "inherit", env });
  child.on("exit", (code) => {
    child = null;
    if (!restarting && !stopping) void shutdown(code ?? 0);
  });
}

function restartElectron() {
  if (!child) {
    startElectron();
    return;
  }
  restarting = true;
  child.once("exit", () => {
    restarting = false;
    startElectron();
  });
  child.kill();
}

const ctx = await esbuild.context({
  ...electronBuildOptions(),
  plugins: [
    {
      name: "folio-restart-electron",
      setup(build) {
        let first = true;
        build.onEnd((result) => {
          if (result.errors.length > 0) return;
          if (first) {
            first = false;
            startElectron();
          } else {
            restartElectron();
          }
        });
      },
    },
  ],
});
await ctx.watch();

async function shutdown(code) {
  if (stopping) return;
  stopping = true;
  child?.kill();
  await ctx.dispose();
  await server.close();
  process.exit(code);
}

process.on("SIGINT", () => void shutdown(0));
process.on("SIGTERM", () => void shutdown(0));
