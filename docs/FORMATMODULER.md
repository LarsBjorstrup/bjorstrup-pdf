# Formatmoduler i Bjorstrup-PDF

Formatmoduler lader Bjorstrup-PDF åbne andre filtyper end PDF. Et modul laver filen om til en PDF, som derefter kan læses, søges i, annoteres og underskrives. Gem og Gem som skriver kun PDF. Originalen ændres aldrig.

## Moduler

1. **Microsoft Word** (`.docx`, `.doc`) bruger en privat kopi af LibreOffice. Grænser: 200 MB og 120 sekunder.
2. **Plain text** (`.txt`) er uafhængigt af LibreOffice. Tegnsæt genkendes automatisk (BOM, UTF-8, UTF-16 med og uden BOM, Windows-1252 og nordisk DOS) og kan skiftes under «More» → «Text encoding and layout…». Meget store filer vises op til 2.000.000 tegn eller 40.000 linjer med en besked. Lange linjer ombrydes.

## Opbygning

1. `modules/contract.ts` er den faste grænseflade: fil ind, PDF ud.
2. `modules/<id>/` er ét modul med `module.json` (beskrivelse til appen), `install.json` (gruppe og tekst i installationsprogrammet) og `src/index.ts`.
3. `modules/common/` er fælles kode, som bygges ind i hvert modul, fx driveren til LibreOffice.
4. `modules/engines/` beskriver delte motorer: fast version, SHA-256 og licens.
5. `electron/modules/` finder moduler og kører én konvertering ad gangen i en arbejdertråd med tidsgrænse, annullering og oprydning. Intet modul indlæses ved opstart.
6. `src/conversion/` er den fælles dialog til et moduls valg.

## Nyt modul

1. Opret `modules/<id>/` efter forbillede af `modules/text/` (uden motor) eller `modules/word/` (med LibreOffice).
2. Tilføj standardvalget i `modules/defaults.json`.
3. Kør `npm run modules:generate`. Det opdaterer `modules/catalog.json` og `build/modules.generated.nsh`.
4. Tilføj tests i `tests/unit/`.

Appens kerne skal ikke ændres. Feltet `sources` i manifestet er reserveret til senere onlinekilder som Google Docs.

## Standardvalg i installationen

Ret `true`/`false` i `modules/defaults.json` og kør `npm run modules:generate`.

## Installation

1. Installationsprogrammet viser modulerne i en grupperet liste med rulning. Kun valgte moduler lægges i `format-modules` i installationsmappen.
2. LibreOffice hentes kun, hvis et modul, der bruger det, er valgt. Ligger den officielle MSI-fil ved siden af installationsprogrammet, bruges den. Ellers hentes den fra The Document Foundation. SHA-256 kontrolleres altid. `msiexec /a` pakker kun filerne ud, så intet registreres i Windows, og der oprettes ingen filtilknytninger.
3. Ved opdatering bevares valget, og LibreOffice genbruges, hvis versionen er den samme. Afinstallation fjerner moduler og motor.
4. Stille installation: `/S /MODULES=text,word` eller `/S /MODULES=none`.

## Portabel exe, zip og testbygning

Den portable exe og zip-filen indeholder ingen moduler og er uændret små. `npm run modules:setup` bygger `Bjorstrup-PDF-Format-modules-<version>.exe`, som lægges i samme mappe som programmet og køres. Den opretter mappen `format-modules` ved siden af programmet og skriver intet i registreringsdatabasen. Slet mappen for at fjerne modulerne. `npm run dist:test-win` bygger den samme fil til testbygningen.

## Sikkerhed

Hver konvertering får en ny arbejdsmappe under appens datamappe (`conversion`). LibreOffice ser kun en kopi af filen og får en ny profil med makroer, opdatering af links, gendannelse og opdateringstjek slået fra. HTML fra moduler vises i et skjult vindue uden JavaScript og netværk.
