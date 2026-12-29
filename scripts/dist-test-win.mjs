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
// Den afleverede produktversions sha256 kan angives (BJPDF_EXPECT_ASAR / BJPDF_EXPECT_MAIN); ellers tjekkes kun før = efter.
const EXPECTED_ASAR = process.env.BJPDF_EXPECT_ASAR || null;
const EXPECTED_MAIN = process.env.BJPDF_EXPECT_MAIN || null;
// Udgangsmappe for testbygningen (standard ../testbygning ved siden af app/).
const TEST_DIR = path.resolve(root, process.env.BJPDF_TESTBUILD_DIR || "../testbygning");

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
if (beforeAsar === "(mangler)" || beforeMain === "(mangler)" || (EXPECTED_ASAR && beforeAsar !== EXPECTED_ASAR) || (EXPECTED_MAIN && beforeMain !== EXPECTED_MAIN)) {
  console.error("STOP: produkt-asar matcher ikke den afleverede.");
  process.exit(1);
}

run("npm", ["run", "assets"]);
run("npx", ["vite", "build", "--outDir", "dist-test", "--emptyOutDir"], {
  VITE_BJPDF_PRODUCT_NAME: "Bjorstrup-PDF TEST",
});
await esbuild.build(electronBuildOptions({ testBuild: true }));
// Format modules for the test build: a standalone setup placed next to the test exe.
run(process.execPath, ["scripts/build-module-setup.mjs", path.join(TEST_DIR, "release")]);

const outDir = path.join(TEST_DIR, "release");
fs.mkdirSync(outDir, { recursive: true });
run("npx", ["electron-builder", "--win", "--config", "electron-builder.test.yml", `-c.directories.output=${outDir}`, "--publish", "never"]);

const afterAsar = sha256(PRODUCT_ASAR);
const afterMain = sha256(PRODUCT_MAIN);
const kontrol = [
  "Kontrol: produkt-asar og produkt-main.cjs er uændrede efter testbygningen.",
  `app.asar før:  ${beforeAsar}`,
  `app.asar efter: ${afterAsar}`,
  `app.asar identisk: ${beforeAsar === afterAsar && (!EXPECTED_ASAR || afterAsar === EXPECTED_ASAR) ? "ja" : "NEJ"}`,
  `main.cjs før:  ${beforeMain}`,
  `main.cjs efter: ${afterMain}`,
  `main.cjs identisk: ${beforeMain === afterMain && (!EXPECTED_MAIN || afterMain === EXPECTED_MAIN) ? "ja" : "NEJ"}`,
  "",
].join("\n");
const kontrolPath = path.join(TEST_DIR, "asar-kontrol.txt");
fs.mkdirSync(path.dirname(kontrolPath), { recursive: true });
fs.writeFileSync(kontrolPath, kontrol);
console.log(kontrol);
if (afterAsar !== beforeAsar || afterMain !== beforeMain || (EXPECTED_ASAR && afterAsar !== EXPECTED_ASAR) || (EXPECTED_MAIN && afterMain !== EXPECTED_MAIN)) {
  console.error("STOP: produktfilerne er ændret.");
  process.exit(1);
}
