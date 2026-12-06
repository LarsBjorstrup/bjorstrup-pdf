# Byggevejledning for Bjorstrup-PDF v1.01

## På Windows (anbefalet til den endelige installer)

1. Installér Node 24 (inkl. npm).
2. Kør følgende i mappen `app`:
   ```
   npm install
   npm run dist:win
   ```
3. Resultatet ligger i `release/`:
   - `Bjorstrup-PDF-Setup-1.0.1.exe`: NSIS-installer til den aktuelle bruger, med genveje og tilknytning til PDF-filer.
   - `Bjorstrup-PDF-1.0.1-portable.exe`: kan køres uden installation og opdaterer sig ikke selv.
   - `Bjorstrup-PDF-1.0.1-win.zip`: den udpakkede app.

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
