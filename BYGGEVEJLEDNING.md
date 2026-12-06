# Byggevejledning for Bjorstrup-PDF v1.02

## På Windows (anbefalet til den endelige installer)

1. Installér Node 24 (inkl. npm).
2. Kør følgende i mappen `app`:
   ```
   npm install
   npm run dist:win
   ```
3. Resultatet ligger i `release/`:
   - `Bjorstrup-PDF-Setup-1.0.2.exe`: NSIS-installer til den aktuelle bruger, med genveje og tilknytning til PDF-filer.
   - `Bjorstrup-PDF-1.0.2-portable.exe`: kan køres uden installation og opdaterer sig ikke selv.
   - `Bjorstrup-PDF-1.0.2-win.zip`: den udpakkede app.

Installeren er ikke kodesigneret, så Windows SmartScreen kan advare ved første start.

## På Linux (sådan er v1.00 bygget, på den fælles computer)

NSIS-installeren kræver Wine, også 32-bit-delen:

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
2. Udpak `Bjorstrup-PDF-TEST-1.0.2-win.zip`.
3. Åbn en kommandoprompt i mappen `app` (fra kildekoden).
4. Kør:

```
npm install
npm run fixtures
set BJPDF_E2E_EXEC=C:\fuld\sti\til\udpakkede-mappe\Bjorstrup-PDF-TEST.exe
npx playwright test -c playwright.config.ts
```

Erstat stien med den faktiske sti til `Bjorstrup-PDF-TEST.exe` i den udpakkede zip-mappe. Tests bruger isolerede midlertidige profiler via `BJPDF_TEST_USER_DATA` og skriver ikke i produktets datamappe.

Den portable fil kan startes manuelt, men e2e skal pege på exe-filen fra den udpakkede zip (ikke på den portable pakke, som først pakker sig ud ved start).
