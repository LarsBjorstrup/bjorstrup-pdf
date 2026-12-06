// D2-eksport i STYRBAR uden dialog (kun STYRBAR – produktets sikringer forhindrer det).
// Brug: node tests/packaged/styrbar-eksport.mjs <STYRBAR-exe> <pdf> <ud.pdf>
// Starter STYRBAR med --remote-debugging-port (vinduet) og --inspect (hovedprocessen).
// Via Node-inspektøren erstattes dialog.showSaveDialog i hovedprocessen, så den svarer <ud.pdf>;
// derefter trykkes Ctrl+E i vinduet via Playwright connectOverCDP, og filen læses bagefter.
// Ingen kode i app.asar er ændret: tricket virker kun, fordi STYRBAR-exe'en tillader --inspect.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const [exe, pdf, out] = process.argv.slice(2).map((p) => path.resolve(p));
if (!exe || !pdf || !out) { console.error("Brug: node tests/packaged/styrbar-eksport.mjs <STYRBAR-exe> <pdf> <ud.pdf>"); process.exit(2); }
if (!/styrbar/i.test(path.basename(exe))) { console.error("FEJL: kun mod STYRBAR-exe"); process.exit(2); }
// Ingen sletning: findes ud-filen allerede, stopper scriptet, så en gammel fil aldrig giver falsk OK.
if (existsSync(out)) { console.error(`FEJL: ${out} findes allerede – vælg et nyt navn`); process.exit(2); }
const CDP = 9371, INSPECT = 9372;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const child = spawn(exe, [`--remote-debugging-port=${CDP}`, `--inspect=${INSPECT}`, "--no-sandbox", pdf], { stdio: "ignore", env: { ...process.env, ELECTRON_DISABLE_SANDBOX: "1" } });

async function getJson(url) { for (let i = 0; i < 60; i++) { try { return await (await fetch(url)).json(); } catch { await sleep(250); } } throw new Error(`svarer ikke: ${url}`); }

async function evalMain(expression) {
  const [target] = await getJson(`http://127.0.0.1:${INSPECT}/json/list`);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  const res = await new Promise((r) => { ws.onmessage = (m) => { const msg = JSON.parse(m.data); if (msg.id === 1) r(msg); }; ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } })); });
  ws.close();
  if (res.result?.exceptionDetails) throw new Error(JSON.stringify(res.result.exceptionDetails));
  return res.result?.result?.value;
}

try {
  const patched = await evalMain(`(() => { const { dialog } = process.mainModule.require("electron");
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: ${JSON.stringify(out)} });
    dialog.showSaveDialogSync = () => ${JSON.stringify(out)}; return "ok"; })()`);
  console.log(`hovedproces: gem-dialog erstattet (${patched})`);
  await getJson(`http://127.0.0.1:${CDP}/json/version`);
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP}`);
  const context = browser.contexts()[0];
  const page = context.pages()[0] ?? (await context.waitForEvent("page"));
  await page.waitForSelector(".page canvas, .page .canvasWrapper", { timeout: 20000 });
  // Her kan Esther først lave sine D2-trin (underskrift m.m.) via page.* som i hendes egne scripts.
  await page.locator("body").click({ position: { x: 5, y: 5 } }).catch(() => {});
  await page.keyboard.press("Control+e");
  for (let i = 0; i < 40 && !existsSync(out); i++) await sleep(250);
  if (!existsSync(out)) throw new Error("eksportfilen kom ikke");
  await sleep(500);
  const head = readFileSync(out).subarray(0, 5).toString("latin1");
  console.log(`eksport: ${out} (${statSync(out).size} byte, starter med ${head})`);
  await browser.close();
  process.exitCode = head === "%PDF-" ? 0 : 1;
} catch (e) { console.error(`FEJL: ${e.message}`); process.exitCode = 1; }
finally { child.kill("SIGTERM"); }
