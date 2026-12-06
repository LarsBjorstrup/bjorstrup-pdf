// Bygger den særskilte Windows-testbygning uden at røre produktfilerne i release/.
import * as esbuild from "esbuild";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { electronBuildOptions } from "./build-electron.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PRODUCT_ASAR = path.join(root, "release/win-unpacked/resources/app.asar");
const PRODUCT_MAIN = path.join(root, "dist-electron/main.cjs");
const EXPECTED_ASAR = "6330c2561d05fa2db1c096f436ec00914ae8d72b758b17f2b7171126a36f811a";
const EXPECTED_MAIN = "46d5c097ef31141dc0ff4c5f99533d43d3f1ee7f521d589955601a3d8f2f2d5e";

function sha256(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function run(cmd, args, env) {
  const r = spawnSync(cmd, args, { cwd: root, stdio: "inherit", env: { ...process.env, ...env } });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

const beforeAsar = fs.existsSync(PRODUCT_ASAR) ? sha256(PRODUCT_ASAR) : "(mangler)";
const beforeMain = fs.existsSync(PRODUCT_MAIN) ? sha256(PRODUCT_MAIN) : "(mangler)";
console.log("produkt app.asar før:", beforeAsar);
console.log("produkt dist-electron/main.cjs før:", beforeMain);
if (beforeAsar !== EXPECTED_ASAR) {
  console.error("STOP: produkt-asar matcher ikke den afleverede.");
  process.exit(1);
}

run("npm", ["run", "assets"]);
run("npx", ["vite", "build", "--outDir", "dist-test", "--emptyOutDir"], {
  VITE_BJPDF_PRODUCT_NAME: "Bjorstrup-PDF TEST",
});
await esbuild.build(electronBuildOptions({ testBuild: true }));

const outDir = path.resolve(root, "../testbygning/release");
fs.mkdirSync(outDir, { recursive: true });
run("npx", ["electron-builder", "--win", "--config", "electron-builder.test.yml", "--publish", "never"]);

const afterAsar = sha256(PRODUCT_ASAR);
const afterMain = sha256(PRODUCT_MAIN);
const kontrol = [
  "Kontrol: produkt-asar og produkt-main.cjs er uændrede efter testbygningen.",
  `app.asar før:  ${beforeAsar}`,
  `app.asar efter: ${afterAsar}`,
  `app.asar identisk: ${beforeAsar === afterAsar && afterAsar === EXPECTED_ASAR ? "ja" : "NEJ"}`,
  `main.cjs før:  ${beforeMain}`,
  `main.cjs efter: ${afterMain}`,
  `main.cjs identisk: ${beforeMain === afterMain && afterMain === EXPECTED_MAIN ? "ja" : "NEJ"}`,
  "",
].join("\n");
const kontrolPath = path.resolve(root, "../testbygning/asar-kontrol.txt");
fs.mkdirSync(path.dirname(kontrolPath), { recursive: true });
fs.writeFileSync(kontrolPath, kontrol);
console.log(kontrol);
if (afterAsar !== EXPECTED_ASAR || afterMain !== EXPECTED_MAIN) {
  console.error("STOP: produktfilerne er ændret.");
  process.exit(1);
}
