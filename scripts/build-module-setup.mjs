// Builds the standalone setup that adds format modules to the portable or unpacked app.
//   node scripts/build-module-setup.mjs [output folder]
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.resolve(process.argv[2] ?? path.join(root, "release"));
const { version } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));

const built = spawnSync(process.execPath, [path.join(root, "scripts/build-modules.mjs")], { stdio: "inherit" });
if (built.status !== 0) process.exit(built.status ?? 1);

// Same NSIS toolchain as electron-builder uses for the main installer.
const require = createRequire(import.meta.url);
const { getMakeNsisPath, getNsisPluginsPath } = require("app-builder-lib/out/toolsets/windows.js");
const include = path.join(path.dirname(require.resolve("app-builder-lib/package.json")), "templates/nsis/include");
const makensis = await getMakeNsisPath();
const plugins = path.join(await getNsisPluginsPath(), "x86-unicode");
mkdirSync(outDir, { recursive: true });
// The name must not contain "Bjorstrup-PDF", which the setup looks for beside itself.
const out = path.join(outDir, `Format-modules-setup-${version}.exe`);

const r = spawnSync(makensis.path, [
  "-WX", "-V2", "-INPUTCHARSET", "UTF8",
  `-DBUILD_RESOURCES_DIR=${path.join(root, "build")}`, `-DPROJECT_DIR=${root}`, `-DVERSION=${version}`, `-DOUT_FILE=${out}`,
  "-XUnicode true", `-X!addincludedir "${include}"`, `-X!addplugindir /x86-unicode "${plugins}"`,
  path.join(root, "build/modules-standalone.nsi"),
], { stdio: "inherit", env: { ...process.env, ...makensis.env } });
if (r.status !== 0) process.exit(r.status ?? 1);
console.log(`Built ${out}`);
