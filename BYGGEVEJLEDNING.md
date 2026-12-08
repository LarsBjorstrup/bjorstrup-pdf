# Byggevejledning for Bjorstrup-PDF v1.10

## På Windows (anbefalet til den endelige installer)

1. Installér Node 24 (inkl. npm).
2. Kør følgende i mappen `app`:
   ```
   npm install
   npm run dist:win
   ```
3. Resultatet ligger i `release/`:
   - `Bjorstrup-PDF-Setup-1.0.10.exe`: NSIS-installer til den aktuelle bruger, med genveje og tilknytning til PDF-filer.
   - `Bjorstrup-PDF-1.0.10-portable.exe`: kan køres uden installation og opdaterer sig ikke selv.
   - `Bjorstrup-PDF-1.0.10-win.zip`: den udpakkede app.

Installeren er ikke kodesigneret, så Windows SmartScreen kan advare ved første start.

Ikon (v1.04): `build/icon.ico` (Mettefix' «2026-12-06_icon v1.01.ico», med 256×256) bruges til exe, installer, afinstallation, genveje og .pdf-tilknytningen; `build/icon.png` til Linux-pakken. Pakken `@napi-rs/canvas` (pdf.js' valgfrie Node-lærred, 35 MB, bruges aldrig i rendereren) udelukkes i alle tre konfigurationer.

Produktets exe har Electron-sikringerne (fuses) `RunAsNode`, `EnableNodeCliInspectArguments` og `EnableNodeOptionsEnvironmentVariable` slået fra (N7, electron-builder.yml).

## På Linux (sådan er v1.00 bygget, på den fælles computer)

NSIS-installeren kræver Wine, også 32-bit-delen. `npm run fixtures` kræver qpdf (`/usr/bin/qpdf`):

```
sudo apt-get install wine wine64 qpdf
sudo dpkg --add-architecture i386 && sudo apt-get update && sudo apt-get install wine32:i386
export WINEPREFIX=/workspace/folio/wine-prefix WINEDEBUG=-all
wineboot -i                     # første gang: opret præfikset
cd app && npm install && npm run dist:win
```

Bemærk:
- Et Wine-præfiks, der er oprettet før wine32 blev installeret, virker ikke («could not load kernel32.dll»). Brug derfor et nyt præfiks.
- `npm run dist:win:noedit` bygger uden at redigere exe-filens ressourcer, hvis Wine ikke er tilgængelig.
- Under Wine kan Bjorstrup-PDF ikke startes (Wine mangler grafikfunktioner, exit 3), og en stille installation (`/S`) gav exit 2. Installation og start skal derfor afprøves på en rigtig Windows-maskine.

## Opdateringer (electron-updater)

- Der er ingen opdateringskilde indbygget, og byggeopsætningen har `publish: null`. Intet bliver publiceret.
- En opdateringskilde (https, generic) kan sættes i indstillingsfilen `%APPDATA%\Bjorstrup-PDF\folio-settings.json` (`updateFeedUrl`).
- Automatiske opdateringer er slået fra som standard. Kun den installerede udgave kan opdatere sig selv.
- Oprettelse af et opdateringsrepo kræver Lars' ja.

## Kontrol før aflevering

```
npm run typecheck && npm run lint && npm test
npm run build && npm run fixtures && xvfb-run -a npx playwright test -c playwright.config.ts
sha256sum release/*.exe release/*.zip > release/sha256.txt
```


## Testbygning (kun til e2e, ikke produktet)

Der findes en særskilt testbygning, hvor testkrogene er slået til med et byggeflag ved kompilering (ikke med en miljøvariabel alene). Den hedder «Bjorstrup-PDF TEST», har appId `dk.bjorstrup.pdf.test` og bruger datamappen `%APPDATA%\Bjorstrup-PDF TEST`. Den deler aldrig profil med produktet. Der laves kun portable og zip — ingen NSIS-installer og ingen filtilknytning.

Byg den uden at røre produktfilerne i `release/`:

```
npm run dist:test-win
```

Resultatet ligger i `../testbygning/release/` (ved siden af `app/`); en anden mappe kan vælges med `BJPDF_TESTBUILD_DIR`. Scriptet kontrollerer, at produktets `app.asar` og `main.cjs` er ens før og efter (og lig `BJPDF_EXPECT_ASAR`/`BJPDF_EXPECT_MAIN`, hvis de er sat). Kontrollen skrives til `<BJPDF_TESTBUILD_DIR>/asar-kontrol.txt` (standard `../testbygning/asar-kontrol.txt`).

### E2E på Windows mod den pakkede testbygning

Kør ikke `npm run e2e`. Den kommando bygger og starter den upakkede udviklingsapp.

E2E kræver Node 22.12 eller nyere (Electron 45 kræver det). Node 20.16 er ikke nok.

1. Installér Node 22.12 eller nyere (inkl. npm), gerne Node 24, hvis det ikke allerede er gjort.
2. Udpak `Bjorstrup-PDF-TEST-1.0.10-win.zip`.
3. Åbn en kommandoprompt i mappen `app` (fra kildekoden).
4. Kør:

```
npm install
set BJPDF_E2E_EXEC=C:\fuld\sti\til\udpakkede-mappe\Bjorstrup-PDF-TEST.exe
npx playwright test -c playwright.config.ts
```

Kør ikke `npm run fixtures` på Windows. Den kræver qpdf i `/usr/bin/qpdf` (Linux) og fejler på Windows, også med qpdf installeret, fordi password.pdf så mangler i kontrolsummen. De færdige test-PDF'er ligger allerede i `tests/fixtures` (med `sha256.txt`).

Erstat stien med den faktiske sti til `Bjorstrup-PDF-TEST.exe` i den udpakkede zip-mappe. Tests bruger isolerede midlertidige profiler via `BJPDF_TEST_USER_DATA` og skriver ikke i produktets datamappe.

Den portable fil kan startes manuelt, men e2e skal pege på exe-filen fra den udpakkede zip (ikke på den portable pakke, som først pakker sig ud ved start).


## Kontrolvariant «STYRBAR» (MÅ ALDRIG UDRULLES)

Formål: Esther og Åge kan gentest D1/D2 direkte mod produktkoden ved at styre exe'en udefra med Playwright over CDP og lægge langsom billedafkodning på udefra. Produktet selv ser bort fra fejlfindingsflag (N7).

- Placering: KUN på den fælles computer (boksen) i `/workspace/bjorstrup-pdf-kontrol/`: én zip (`Bjorstrup-PDF-1.0.10-STYRBAR-win-ALDRIG-UDRUL.zip`), `MANIFEST-sha256.txt` (sha256 for hver fil i zippen), `ZIP-sha256.txt` og `LAES-FOERST.txt`. Den ligger IKKE i Google Drev, fordi projektmappen synkroniseres til Lars' pc. Ingen installer, ingen filtilknytning. Må aldrig gives til brugere, lægges i produktmappen eller udrulles. Esther får den overført direkte til sin testmaskine efter aftale med Bossman.
- Samme `app.asar` som produktet (bevis: identisk sha256 i `asar-kontrol.txt`). Eneste forskel: exe-navnet `Bjorstrup-PDF-STYRBAR.exe` og sikringen `EnableNodeCliInspectArguments` = til. Produktets kode læser denne sikring i sin egen exe, når der er givet et fejlfindingsflag. Fjernstyring kræver både exe-navnet med STYRBAR og sikringen. Ellers fjernes Chromiums fejlfindingsflag, før DevTools-serveren starter, programmet starter normalt, og startloggen får `event=debug-switch-ignored`. I produktet virker Node-flagene `--inspect`, `--inspect-brk` og `--inspect-port` ikke (sikringen EnableNodeCliInspectArguments er slået fra), `NODE_OPTIONS` ignoreres (EnableNodeOptionsEnvironmentVariable fra), og `ELECTRON_RUN_AS_NODE` ignoreres (RunAsNode fra). Startlogglinjen er fx `event=debug-switch-ignored switches=inspect-brk,remote-debugging-port env=ELECTRON_RUN_AS_NODE`; den indeholder kun navne fra en fast liste i koden, aldrig værdier, porte, filnavne eller stier. `NODE_OPTIONS` fjernes af Electron selv, før app-koden kører, og giver derfor ingen loglinje.
- Datamappe: `%APPDATA%\Bjorstrup-PDF STYRBAR Portable` (portable) eller `%APPDATA%\Bjorstrup-PDF STYRBAR` (zip). Den rører aldrig Lars' data.

Byg (efter `npm run build`, så `dist/` er produktets):

```
npm run dist:styrbar-win
```

Resultatet ligger i `release-styrbar/`. Kontrollér bagefter, at `release-styrbar/win-unpacked/resources/app.asar` har samme sha256 som `release/win-unpacked/resources/app.asar`.

### Sådan styrer Esther kontrolvarianten

1. Udpak zip-filen (eller brug den portable fil) i en testmappe, fx `C:\BjorstrupPDFTest\styrbar`.
2. Start den med en port, kun på 127.0.0.1:

```
C:\BjorstrupPDFTest\styrbar\Bjorstrup-PDF-STYRBAR.exe --remote-debugging-port=9333
```

3. Tilslut med Playwright (Node 22.12+):

```js
import { chromium } from "playwright";
const browser = await chromium.connectOverCDP("http://127.0.0.1:9333");
const page = browser.contexts()[0].pages()[0];
// Langsom billedafkodning lagt på udefra (som e2e-hjælperen slowImageDecoding i k6-underskrift.spec.ts):
await page.evaluate((ms) => {
  const orig = window.createImageBitmap.bind(window);
  window.createImageBitmap = (...a) => new Promise((r) => setTimeout(r, ms)).then(() => orig(...a));
}, 1500);
// ... herefter underskriftsforløbet via brugerfladen (G, tegn/importér, «Approve and add signature», skift side, Ctrl+S/Ctrl+E).
```

Produktet har ingen testkroge (`window.__folioTest` findes ikke); styringen sker via brugerfladen.

### Eksport uden dialog (D2) i STYRBAR

Der er ingen ekstra funktion i app.asar (den er identisk med produktets). I stedet startes STYRBAR også med Node-inspektøren, og hovedprocessens gem-dialog erstattes udefra, så Ctrl+E skriver direkte til en valgt fil:

```
node tests/packaged/styrbar-eksport.mjs <sti>\Bjorstrup-PDF-STYRBAR.exe <ind.pdf> <ud.pdf>
```

Scriptet starter exe'en med `--remote-debugging-port=9371 --inspect=9372`, sætter via inspektøren `dialog.showSaveDialog` til at svare `<ud.pdf>`, trykker Ctrl+E i vinduet via `connectOverCDP` og kontrollerer, at `<ud.pdf>` starter med `%PDF-`. Esther kan indsætte sine D2-trin (underskrift m.m.) før Ctrl+E. Scriptet nægter at køre mod en exe uden STYRBAR i navnet og mod en ud-fil, der allerede findes. Mod produktet virker metoden ikke, fordi `--inspect` er spærret af sikringen.

### Negativ kontrol mod v1.01

v1.01-produktet har ingen N7-spærre og kan derfor styres på samme måde:

```
<sti>\Bjorstrup-PDF.exe --remote-debugging-port=9333
```

Kør samme script med samme forsinkelse (fx 1500 ms) mod v1.01. Alternativ til forsinket afkodning: CPU-drosling over CDP, som på boksen udløste D1 i v1.01 fra 4 gange langsommere CPU:

```js
const cdp = await page.context().newCDPSession(page);
await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
```

Opskrift (kun brugerfladen, ingen testkroge): åbn en PDF med mindst 4 sider, gå til side 2, tryk G, tegn en underskrift, klik «Approve and add signature» og blad straks (inden for et sekund) videre til side 4 med PageDown eller rullehjulet. I v1.01 og v1.02 springer visningen tilbage til side 2, når underskriften er tegnet (N8). Start derefter en ny underskrift og godkend: i v1.01/v1.02 lander den på side 2 (D1). I v1.03 bliver visningen på side 4, og den nye underskrift lander på side 4. Forventet: D1 (underskriften lander på side 1 i stedet for den aktuelle side) og/eller D2 (gem/eksport af formularen afbrydes) kan udløses i v1.01. Mod STYRBAR 1.0.10 skal de ikke kunne udløses. Brug en isoleret Windows-profil eller testmappe, så v1.01 ikke rører Lars' data (v1.01 bruger `%APPDATA%\Bjorstrup-PDF`).

### Bevis for at produktet afviser fjernfejlfinding

```
node tests/packaged/n7-fjernfejlfinding.mjs <produkt-exe> [<styrbar-exe>]
```

Kontrollerer, at produktet ved `--remote-debugging-port`, `--inspect`, `--inspect-brk`, `--inspect-port`, `--remote-debugging-pipe`, `NODE_OPTIONS=--inspect` og `ELECTRON_RUN_AS_NODE=1` starter normalt, ikke åbner porten (og ikke kører som Node), og skriver `event=debug-switch-ignored` med kun flagnavne i startloggen (undtagen NODE_OPTIONS, se ovenfor), at det starter normalt uden flag, og at STYRBAR svarer på CDP og kan styres med `connectOverCDP`. På den fælles computer køres det mod Linux-pakker af samme konfiguration (samme app.asar). På Windows kan Esther køre det mod `Bjorstrup-PDF.exe` fra produktets zip og `Bjorstrup-PDF-STYRBAR.exe`.

### Testbygningen

Testbygningen «Bjorstrup-PDF TEST» beholder fjernfejlfinding, fordi Playwright-e2e starter den med `--inspect=0` og `--remote-debugging-port=0`.
