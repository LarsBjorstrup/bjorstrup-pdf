// N7 (v1.03): kontrol af fjernfejlfinding i de pakkede udgaver.
// Brug: node tests/packaged/n7-fjernfejlfinding.mjs <produkt-exe> [<styrbar-exe>]
// Produktet skal afvise --remote-debugging-port, --remote-debugging-pipe og --inspect (exit 1, port lukket)
// og starte normalt uden flag. Kontrolvarianten STYRBAR skal svare på CDP og kunne styres med Playwright.
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";

const [product, styrbar] = process.argv.slice(2);
if (!product) { console.error("Brug: node n7-fjernfejlfinding.mjs <produkt-exe> [<styrbar-exe>]"); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok, text) => { console.log(`${ok ? "OK  " : "FEJL"} ${text}`); if (!ok) failures++; };

function start(exe, args) {
  const home = mkdtempSync(path.join(os.tmpdir(), "n7-"));
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), APPDATA: path.join(home, "AppData"), ELECTRON_DISABLE_SANDBOX: "1" };
  for (const k of Object.keys(env)) if (k.startsWith("BJPDF_")) delete env[k];
  const child = spawn(exe, [...args, "--no-sandbox"], { env, stdio: ["ignore", "ignore", "pipe"] });
  const exited = new Promise((r) => child.on("exit", (code) => r(code)));
  return { child, exited };
}
async function portAnswers(port) {
  try { const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(800) }); return r.ok; } catch { return false; }
}
async function refused(label, args, port) {
  const { child, exited } = start(product, args);
  let opened = false, code = null;
  const t0 = Date.now();
  while (Date.now() - t0 < 10_000) {
    if (port && (await portAnswers(port))) opened = true;
    code = await Promise.race([exited, sleep(250).then(() => null)]);
    if (code !== null) break;
  }
  if (code === null) { child.kill("SIGKILL"); await exited; }
  check(code === 1 && !opened, `produkt afviser ${label}: exit=${code}, port åben=${opened}`);
}

await refused("--remote-debugging-port", ["--remote-debugging-port=9341"], 9341);
await refused("--inspect", ["--inspect=9342"], 9342);
await refused("--inspect-brk", ["--inspect-brk=9343"], 9343);
await refused("--remote-debugging-pipe", ["--remote-debugging-pipe"], null);
{
  const { child, exited } = start(product, []);
  const code = await Promise.race([exited, sleep(5000).then(() => "kører")]);
  check(code === "kører", `produkt starter normalt uden flag (efter 5 s: ${code})`);
  child.kill("SIGTERM"); await Promise.race([exited, sleep(5000)]); child.kill("SIGKILL");
}
if (styrbar) {
  const { child, exited } = start(styrbar, ["--remote-debugging-port=9344"]);
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { up = await portAnswers(9344); if (!up) await sleep(250); }
  check(up, "STYRBAR svarer på --remote-debugging-port");
  if (up) {
    const browser = await chromium.connectOverCDP("http://127.0.0.1:9344");
    let page = null;
    for (let i = 0; i < 40 && !page; i++) { page = browser.contexts().flatMap((c) => c.pages())[0] ?? null; if (!page) await sleep(250); }
    const title = page ? await page.title() : null;
    check(!!page, `STYRBAR kan styres med Playwright connectOverCDP (vindue: ${title})`);
    await browser.close().catch(() => undefined);
  }
  child.kill("SIGTERM"); await Promise.race([exited, sleep(5000)]); child.kill("SIGKILL");
}
console.log(failures === 0 ? "N7: ALLE KONTROLLER BESTÅET" : `N7: ${failures} KONTROL(LER) FEJLEDE`);
process.exit(failures === 0 ? 0 : 1);
