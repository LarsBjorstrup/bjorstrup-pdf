# Bjorstrup-PDF v1.11

Bjorstrup-PDF er en let PDF-læser og -skriver til Windows. Den kan åbne, læse, søge, markere, tegne, skrive tekstnoter, underskrive visuelt, printe og gemme. Alt sker lokalt på computeren: ingen upload og ingen telemetri.

Bygget med Electron 45, React 19, TypeScript, Vite 8 og PDF.js 6.5 (Mozilla).

## Sådan bruges Bjorstrup-PDF

- **Åbn en PDF:** Klik på Åbn (Ctrl+O), træk filen ind i vinduet eller brug «Åbn med» i Windows.
- **Start (fra v1.05; side 1 fra v1.06):** Programmet starter altid uden en åben fil. Startsiden viser de tidligere filer som ikoner i en liste til venstre. Klik åbner filen. Krydset i hjørnet fjerner kun filen fra listen, aldrig selve filen. Findes filen ikke længere, kommer en besked, og man kan fjerne den fra listen. En fil, man åbner igen (fra listen, Åbn eller dobbeltklik), starter altid på side 1; zoom, drejning og sidevisning huskes.
- **Zoom:** Ctrl+musehjul zoomer ét trin pr. hjulhak omkring musemarkøren; små hjulbevægelser (frit musehjul, touchpad-rulning med Ctrl) samles, så ét trin svarer til et almindeligt hjulhak. Knib på touchpad zoomer glidende. Musehjul alene ruller.
- **Søg:** Ctrl+F. Brug F3 og Skift+F3 til næste og forrige træf. Resultatlisten viser sidetal og tekststykke.
- **Værktøjer:** V vælg, H markér (flere farver), D tegn (farve og tykkelse), T tekst (farve og størrelse) og G underskrift.
- **Flyt med mellemrum (v1.08, Ø7):** Hold mellemrum nede i dokumentvisningen: markøren bliver til flyttesymbolet, og træk med musen flytter dokumentet vandret og lodret på alle zoomniveauer. Slip mellemrum, så kommer normal markør og værktøj tilbage. Gælder ikke i tekstfelter, søgefeltet, dialoger, på knapper eller under tekstredigering i dokumentet.
- **Søgning lige efter åbning (v1.08, D-K1):** En søgning, der startes, før PDF-motoren er klar, venter nu og giver det rigtige antal træf.
- **Luk med ugemte ændringer (v1.09, E9):** Lukkes vinduet lige efter en ændring, spørger programmet nu altid «Save changes to …?». Før kunne vinduet i sjældne tilfælde lukke uden at spørge. Svarer programmet ikke inden for 5 sekunder, kommer en systemdialog med «Keep open» og «Close anyway» («Keep open» er forvalgt).
- **Tekstfelt ved første klik (v1.10, Ø7 R10):** Et klik med tekstværktøjet lige efter åbning mister ikke længere tekstfeltet (set på Windows). Programmet husker et klik, der kom, før siden var klar til redigering, og sætter feltet, når siden er klar; og en gentagen «tilpas bredde» uden skalaskift fjerner ikke længere et tomt felt.
- **Nyt design (v1.11):** Roligt, redaktionelt udseende: varm papirflade, hårfine kanter, én skovgrøn accentfarve og støvede overstregningsfarver. Mærket med brillerne (ikonvariant D) står i titellinjen, på startsiden og i Om-dialogen. Skriften i brugerfladen er som standard meget stor (grundstørrelse 16 px i stedet for 13 px). Værktøjerne (vælg, markér, tegn, tekst, underskrift, fortryd, gentag) ligger i en flydende pille nederst over dokumentet; deres valg åbner opad. Bliver vinduet for smalt, flyttes de sekundære knapper ind i menuen «More», så intet forsvinder. Alle genveje er uændrede.
- **Fortryd og gentag:** Ctrl+Z og Ctrl+Y eller knapperne i værktøjspillen. Gentag efterlader ingen markeringsramme, og Esc fjerner altid en markering (Esc sletter intet). Knapperne følger, om der er noget at fortryde eller gentage. Fortryder man tilbage til den sidst gemte tilstand, står dokumentet som gemt igen.
- **Gem:**
  - Ctrl+S (Gem) spørger først: «Overwrite», «Save as…» eller «Cancel». «Cancel» er valgt på forhånd og er den fremhævede (grønne) knap. I beskeden «Save changes to …?» er «Cancel» ligeledes fremhævet og forvalgt (Enter og Esc vælger Cancel). Vælger man «Save» der, kommer overskrivningsspørgsmålet som ovenfor.
  - Ctrl+Skift+S eller knappen «Save as…» gemmer en ny fil, som derefter er den åbne fil.
  - Ctrl+E (Eksportér kopi) gemmer en kopi og lader det åbne dokument være uændret.
  - Er filen ændret af et andet program, efter Bjorstrup-PDF åbnede den, overskriver Gem den ikke. Brug Gem som.
  - Der skrives altid først til en midlertidig fil, som derefter erstatter den gamle.
- **Print:** Ctrl+P. Noter, markeringer og underskrifter kommer med.
- **Natlæsning:** N. Indstillingen huskes også efter genstart og er uafhængig af lyst eller mørkt tema.
- **Underskrift:**
  - Man kan tegne, importere et billede eller tage et billede med kameraet.
  - Skrivefeltet har en grøn ramme, en hjælpelinje og teksten «Sign here». Forhåndsvisningen har fast størrelse og ensfarvet lys baggrund, så intet flytter sig, når pennen slippes. Den gemte underskrift er gennemsigtig.
  - Kameraet starter først, når man klikker «Use camera».
  - Underskriften lægges først i dokumentet, når man klikker «Approve and add signature».
  - Visuelle underskrifter er ikke kryptografiske digitale certifikater.
- **Opdateringer:** I About Bjorstrup-PDF kan automatiske opdateringer slås til og fra. Standard er fra. Der er ingen opdateringskilde indbygget.
- **Adgangskodebeskyttede PDF'er:** Bjorstrup-PDF spørger om adgangskoden og husker den kun, mens dokumentet er åbent. Gemte filer forbliver beskyttede. Der gemmes ingen miniature af beskyttede dokumenter.
- **Indstillinger og data:** Vinduets placering, tema, natlæsning og opdateringer gemmes i `folio-settings.json` i datamappen. Filen læses også, hvis den er gemt med BOM (UTF-8 eller UTF-16, fx fra Notesblok eller PowerShell). Senest åbnede filer og en eventuel gemt underskrift ligger lokalt i appens IndexedDB i samme mappe.
  - Installeret udgave: `%APPDATA%\Bjorstrup-PDF`.
  - Portable udgave (fra v1.03): `%APPDATA%\Bjorstrup-PDF Portable`. De to udgaver deler ikke data og kan køre samtidig.
  - Ved afinstallation spørger programmet, om datamappen skal slettes (Nej er valgt på forhånd). Stille afinstallation og opdatering beholder data. Den portable mappe slettes i hånden.
- **Startlog:** `logs\start.log` i datamappen (højst 256 KB, én gammel kopi `start.log.1`). Én linje pr. hændelse (start, vindue vist, afslutning med exit-kode, nægtet enkeltinstans-lås, fejl). Tider er i UTC. Ingen filnavne, stier eller dokumentindhold.
- **Fjernfejlfinding:** Produktet ser bort fra `--remote-debugging-port`, `--remote-debugging-pipe`, `--inspect`, `--inspect-brk`, `--inspect-port`, `NODE_OPTIONS` og `ELECTRON_RUN_AS_NODE`: det starter normalt og åbner ingen port. For kommandolinjeflagene og `ELECTRON_RUN_AS_NODE` skriver det `event=debug-switch-ignored` med kun flagnavne i startloggen. `NODE_OPTIONS` fjernes af Electron selv, før app-koden kører, og giver derfor ingen loglinje. Kun testbygningen og den særskilte kontrolvariant «STYRBAR» tillader fjernfejlfinding (se BYGGEVEJLEDNING.md).
- **Skift fra Folio v1.00:** et nyt `productName` og `app.setName("Bjorstrup-PDF")` giver en ny mappe under `%APPDATA%`. Indstillinger, session og IndexedDB fra Folio v1.00 følger derfor ikke automatisk med. Den interne oprindelse `app://folio` er uændret.
- **Skrifttype:** Menuen «More» (…) › «Font…» eller knappen «Interface font…» på startsiden vælger skrifttypen for knapper og menuer: Lars 1 (standard, pakket med; vises 20 % større, fordi skrifttypen af natur ser mindre ud), Segoe UI, Arial eller Verdana. I samme dialog vælges størrelsen på normalskriften: Small, Normal (standard), Large eller Extra large. Overskrifter, knapper, menuer, dialoger og fillisten skalerer i samme forhold. Valgene huskes og slår igennem med det samme. PDF-siderne påvirkes ikke. De øvrige skrifttyper beholder deres sædvanlige størrelse (uden de 20 %).
- **Alle genveje:** Tryk ?.

Brugerfladen er på engelsk, som i byggeprompten.

## Sådan køres Bjorstrup-PDF fra kildekoden

Krav: Node 24 og npm.

```
npm install
npm run dev          # Vite-udviklingsserver + Electron
```

Kør den byggede udgave uden udviklingsserver:

```
npm run build
npx electron .
```

## Tests

| Kommando | Hvad |
|---|---|
| `npm run typecheck` | TypeScript (renderer og hovedproces) |
| `npm run lint` | ESLint |
| `npm test` | Enhedstests (Vitest) |
| `npm run fixtures` | Laver syntetiske test-PDF'er i tests/fixtures. Kræver qpdf i `/usr/bin/qpdf` (Linux) og fejler derfor på Windows. Det er ikke nødvendigt: de færdige test-PDF'er ligger allerede i tests/fixtures |
| `xvfb-run -a npx playwright test -c playwright.config.ts` | E2E-tests pr. acceptkriterie (Electron, isolerede profiler) |

E2E-testene starter Bjorstrup-PDF med `BJPDF_TEST=1`, `BJPDF_TEST_USER_DATA=<midlertidig mappe>` og `BJPDF_TEST_FAKE_CAMERA=1` (simuleret kamera). Krogene virker ikke i den pakkede app. De bruger kun genererede test-PDF'er.

## Pakning

Se BYGGEVEJLEDNING.md.

## Mapper

| Mappe | Indhold |
|---|---|
| electron/ | Hovedproces: opstart (bootstrap/), vindue (window/), IPC (`ipc/fileIpc.ts`, `ipc/appIpc.ts`, `ipc/fileGrants.ts`), filer, indstillinger og opdateringer |
| src/ | Brugerflade (React), apphooks og lazy-dialoger (`src/app/`: `useDocumentSession`, `useSaveExport`, `usePreferences`, `useLayout`, `AppDialogs`), redigering (`src/edit/`: inkl. `undoStack.ts`) og PDF-visning (`src/viewer/`: inkl. `documentInfo.ts`, `textSearch.ts`) |
| src/signature/ | Underskrift: tegn, importér, kamera, placering og feltgenkendelse |
| tests/unit, tests/e2e | Tests |
| tests/packaged | Kontrol af de pakkede udgaver (N7: fjernfejlfinding; STYRBAR-eksport uden dialog) |
| scripts/ | Byg, udvikling og test-PDF'er |

## Formatmoduler

Se [docs/FORMATMODULER.md](docs/FORMATMODULER.md) for Word- og tekstmodulerne, standardvalg og installation til den portable udgave.
