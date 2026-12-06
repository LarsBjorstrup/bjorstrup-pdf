// N7 (v1.03): kontrol af fjernfejlfinding i de pakkede udgaver.
// Brug: node tests/packaged/n7-fjernfejlfinding.mjs <produkt-exe> [<styrbar-exe>]
// Produktet skal se bort fra --remote-debugging-port, --remote-debugging-pipe og --inspect: det starter normalt,
// porten åbnes aldrig, og startloggen får linjen event=debug-switch-ignored. Uden flag starter det normalt. Kontrolvarianten STYRBAR skal svare på CDP og kunne styres med Playwright.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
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
  return { child, exited, home };
}
function startLogText(home) {
  try {
    const cfg = path.join(home, ".config");
    return readdirSync(cfg).map((d) => { try { return readFileSync(path.join(cfg, d, "logs", "start.log"), "utf8"); } catch { return ""; } }).join("");
  } catch { return ""; }
}
async function portAnswers(port) {
  try { const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(800) }); return r.ok; } catch { return false; }
}
async function ignored(label, args, port) {
  const { child, exited, home } = start(product, args);
  let opened = false;
  let code = null;
  const t0 = Date.now();
  while (Date.now() - t0 < 6000) {
    if (port && (await portAnswers(port))) opened = true;
    code = await Promise.race([exited, sleep(250).then(() => null)]);
    if (code !== null) break;
  }
  const running = code === null;
  child.kill("SIGTERM"); await Promise.race([exited, sleep(5000)]); child.kill("SIGKILL");
  const logged = /event=debug-switch-ignored/.test(startLogText(home));
  check(running && !opened && logged, `produkt ser bort fra ${label}: kører=${running}, port åben=${opened}, logget=${logged}`);
}

await ignored("--remote-debugging-port", ["--remote-debugging-port=9341"], 9341);
await ignored("--inspect", ["--inspect=9342"], 9342);
await ignored("--inspect-brk", ["--inspect-brk=9343"], 9343);
await ignored("--remote-debugging-pipe", ["--remote-debugging-pipe"], null);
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
