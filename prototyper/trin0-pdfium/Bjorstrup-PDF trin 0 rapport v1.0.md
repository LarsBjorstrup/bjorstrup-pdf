# Bjorstrup-PDF trin 0 rapport v1.0: PDFium-prototype og testkorpus

Dato: 13.12.2026. Skrevet af Jesper (udvikler). Grundlag: vurdering-pdf-redigering-20261213.md og Bossmans beslutninger 13.12.2026 (PDFium via @embedpdf/pdfium, repo offentligt og UNLICENSED, advarsel ved underskrevne PDF'er). Kun trin 0: intet er ændret i selve appen. Alt nedenfor er målt på boksen, medmindre det er markeret «Afklares».

## 1. Resultat kort

1. Prototypen (Node 24 + @embedpdf/pdfium 2.15.1, wasm 4,5 MB) kan åbne, liste sideobjekter, flytte og slette billeder, tilføje ny tekst, rette en eksisterende tekstlinje og gemme, både fuldt og inkrementelt. Prototypen kørte uden fejl på alle 7 redigerede korpusfiler. Der var dog afvigelser i resultatet: tegndefekt i 02, restriktion ignoreret i 05a og brudt signatur i 04 (se afsnit 3). Flyt og slet af billeder er kun afprøvet på filer med billeder (05a, 06 og 07), fordi 01–04 og 05b ikke har billeder.
2. Wrapperen giver adgang til 449 funktioner, og grundkaldene til trin 1 og 2 er med. Der er huller: strukturtræet (tagging) kan ikke skrives, nye fonte kan ikke subsettes, der er intet direkte kald til at tjekke, om en glyf findes, objekter kan ikke kopieres mellem dokumenter, og tilladelser håndhæves ikke (afsnit 2.2).
3. Krypteringen bevares ved gem. Taggingen bevares for eksisterende indhold, men ny tekst bliver utagget. En signatur brydes ved fuld gem. Ved inkrementel gem er den teknisk intakt, men ændringen markeres som ikke tilladt.
4. Delvise fonte giver den forventede defekt: tegn, der ikke findes i fonten, vises som tomme kasser uden fejlmelding.
5. Visning med PDF.js og redigering med PDFium bruger samme koordinatsystem. Den samme tekstlinje afviger cirka 0,5 pt mellem de to, fordi PDFium giver glyfboksen og PDF.js grundlinje og fremføring. Det er nok til markering, men ikke til pixelpræcis justering. Genindlæsning og fortryd er hurtige nok.
6. Trin 0 modsiger ikke tidsskønnene. Trin 1 tager 2–3 uger. Trin 2 skal planlægges til 4 uger, og det er under forbehold: korpus er venligt (én linje er ét tekstobjekt), og brugerflade, worker og IPC er ikke prøvet. Afklares med «rigtige» PDF'er i starten af trin 1.

## 2. Prototypen

Filer (på boksen i /workspace/bjorstrup-pdf/trin0/ og i repoet under prototyper/trin0-pdfium/):
- proto.mjs: CLI med kommandoerne list, edit og undo-test. Første udkast blev skrevet af Claude Opus ud fra wrapperens signaturer og derefter kørt og efterprøvet her.
- maaling.mjs: måling af samspillet mellem PDF.js og PDFium.
- tjek.py: tjekker kryptering, tagging (StructTreeRoot, MarkInfo, MCID), signaturer (pyHanko) og tekst (pdftotext).
- koer-alle.sh kører det hele. wrapper-funktioner.txt er listen over alle 449 funktioner.

### 2.1 Afprøvede operationer (alle lykkedes)

| Operation | PDFium-kald | Resultat |
|---|---|---|
| Åbn (også med adgangskode) | FPDF_LoadMemDocument | ok, 4,5 ms for 60 sider |
| List objekter | FPDFPage_CountObjects/GetObject, FPDFPageObj_GetType/GetBounds/GetMatrix/GetMarkedContentID, FPDFTextObj_GetText/GetFont/GetFontSize, FPDFFont_GetBaseFontName/GetIsEmbedded | Tekst, billeder og stier med grænser, matrix, font og MCID |
| Flyt billede | FPDFPageObj_Transform | ok (vist visuelt) |
| Slet billede | FPDFPage_RemoveObject + FPDFPageObj_Destroy | ok (vist visuelt) |
| Ny tekst, standardfont | FPDFPageObj_NewTextObj('Helvetica') + FPDFText_SetText | ok |
| Ny tekst med æøå | FPDFText_LoadFont (DejaVuSans TTF, CID) + FPDFPageObj_CreateTextObj | ok, men hele fonten indlejres (+ca. 420 KB pr. dokument) |
| Ret eksisterende linje | FPDFText_SetText på det fundne tekstobjekt | ok, når tegnene findes i fonten (se korpus 02). Kerning og tegnafstand (TJ) i det oprindelige objekt går tabt |
| Skriv sideindhold | FPDFPage_GenerateContent | ok |
| Gem fuldt | PDFiumExt_SaveAsCopy | ok |
| Gem inkrementelt | FPDF_SaveAsCopy(doc, writer, 1 = FPDF_INCREMENTAL) | ok. Originalen er uændret som første del af filen |
| Fortryd slet | FPDFPage_RemoveObject og derefter FPDFPage_InsertObjectAtIndex med samme håndtag | ok. Objektlisten er identisk før og efter, også efter gem |
| Fortryd flyt | FPDFPageObj_GetMatrix før, FPDFPageObj_SetMatrix efter | ok, identisk |

### 2.2 Wrapperens dækning

Med i wrapperen (udvalg): FPDFPageObj_* (opret sti, rektangel, tekst og billede, transform, matrix, farver, stregbredde, mærker), FPDFPath_* (MoveTo, LineTo, BezierTo, Close, DrawMode), FPDFImageObj_* (LoadJpegFile, SetBitmap, SetMatrix, GetImageDataRaw), FPDFText_LoadFont, LoadStandardFont, LoadCidType2Font, SetText og SetCharcodes, FPDFFont_* (GetGlyphWidth, GetFontData, GetIsEmbedded), FPDFPage_InsertObject, InsertObjectAtIndex, RemoveObject og GenerateContent, FPDF_ImportPages, FPDF_NewFormObjectFromXObject, FPDF_StructTree_* (kun læsning), FPDFSignatureObj_* (kun læsning), FPDF_GetDocPermissions, FPDF_GetSecurityHandlerRevision og embedpdf's egne EPDF_SetEncryption, EPDF_RemoveEncryption og EPDF_UnlockOwnerPermissions.

Mangler eller er begrænset:
1. Strukturtræet (tagging) kan ikke skrives. PDFium har det ikke. Sletter man et objekt med MCID, efterlader det en dinglende reference i strukturtræet. Ny utagget tekst i en fil med Marked=true bryder PDF/UA, medmindre den mærkes som Artifact. Der kan sættes MCID-mærker på nye objekter (FPDFPageObj_AddMark og SetIntParam), men de kan ikke kobles ind i StructTreeRoot. Afklares: om nye objekter skal mærkes som Artifact, eller om tagging må repareres med et andet værktøj.
2. Ny font indlejres altid helt. Der findes ingen subset-funktion. Afklares: om det er acceptabelt (+ca. 0,4 MB pr. font), eller om fonten skal subsettes før indlæsning (fx med et JS-bibliotek med MIT-licens).
3. Der findes intet direkte kald, der fortæller, om et tegn findes i en indlejret font. FPDFFont_GetGlyphWidth er upålidelig, fordi den giver .notdef-bredden. En rundtur virker: læs teksten tilbage med FPDFTextObj_GetText efter SetText. I 02 fangede den, at «xyz QW» manglede. Det er kun afprøvet på én fil. Ved subset-fonte med Identity-H uden ToUnicode kan der komme forkerte glyffer frem for tomme kasser. Afklares i trin 2.
4. Der er ingen kopiering af enkelte objekter mellem dokumenter (kun hele sider via ImportPages). Det hører til trin 3.
5. Gem i PDFium respekterer ikke ejerrestriktioner. Filen 05a («må ikke ændres», kun med ejerkode) blev rettet og gemt uden ejerkoden. Appen skal selv tjekke FPDF_GetDocUserPermissions, som findes i wrapperen (FPDF_GetDocPermissions giver alle rettigheder, når filen er åbnet med ejerkode), og advare eller stoppe.
6. Tekst inde i Form XObjects findes ikke af prototypen, fordi den kun ser på sidens øverste niveau. Det skal med i trin 2.
7. Fortryd med objekthåndtag kræver regler for ejerskab. Et fjernet objekt må ikke destrueres, før fortryd-posten kasseres, og håndtag bliver ugyldige, når siden lukkes (FPDF_ClosePage). Siderne skal derfor holdes åbne i rette-tilstand.

## 3. Testkorpus og resultater

Korpus genereres af korpus/gen-korpus.mjs (pdf-lib, MIT) og korpus/gen-korpus.py (Pillow, LibreOffice, pyHanko og pikepdf). Alt indhold er egenproduceret, så der er ingen fremmede licenser. Signaturen bruger et selvsigneret testcertifikat, der kun findes på boksen og ikke ligger i repoet.

| Fil | Indhold | Efter ret og gem (fuld / inkrementel) |
|---|---|---|
| 01-almindelig-tekst | Helvetica (ikke indlejret), 4 linjer | Linjen er rettet til «Linje tre RETTET æøå», og ny tekst er tilføjet. Begge gemmemåder ok |
| 02-subset-font | DejaVuSans som delvis CID-font (Identity-H) | Rettelsen til «Rettet: æøå xyz QW» gav «Rettet: æøå» efterfulgt af tomme kasser. Tegnene x, y, z, Q og W findes ikke i delfonten. Defekten kom uden fejlmelding, og SetText returnerede true |
| 03-tagged | LibreOffice, tagged (StructTreeRoot, MarkInfo, 6 MCID) | StructTreeRoot, Marked og alle 6 MCID er bevaret, og den rettede linje beholder sit MCID. Ny tekst er utagget (MCID -1) |
| 04-signeret | 01 signeret med pyHanko (PAdES, hele filen dækket) | Fuld gem: signaturen er brudt (intakt = falsk). Inkrementel gem: signaturen er intakt for den signerede version, men pyHanko melder ændringsniveau OTHER, altså ikke tilladte ændringer, som læsere viser som ugyldige |
| 05a-krypteret-ejer-aes256 | AES-256 (R6), ingen brugerkode, ejerkode og «må ikke ændres» | Krypteringen er bevaret (R6, 256 bit) i begge gemmemåder. Rettelsen blev gennemført trods restriktionen (se 2.2 punkt 5) |
| 05b-krypteret-bruger-aes128 | AES-128 (R4), brugerkode | Åbnet med kode. Krypteringen er bevaret (R4, 128 bit), og den gemte fil kræver stadig koden |
| 06-billeder-figurer | JPEG, PNG med alfa, rektangel, cirkel, linje og trekant | Billede 1 er flyttet, billede 2 er slettet, og figurerne er uændrede (visuelt tjek før og efter). Fortrydtesten var identisk |
| 07-stor-60-sider | 60 sider med tekst og billede | Bruges til tidsmåling (afsnit 4) |

Konklusion for signerede filer: Det understøtter beslutningen. Rette-tilstanden advarer om, at underskriften bliver ugyldig, og foreslår Gem som ny fil (fuld gem). Originalen røres ikke. Vigtigt: ved fuld gem står signaturfeltet tilbage med en forældet ByteRange, så den nye fil viser en brudt underskrift. Kopien bør fjerne signaturværdien eller feltet. Afklares: hvordan Acrobat viser inkrementelt gemte ændringer, og certificerede signaturer (DocMDP), som ikke er med i korpus endnu.

## 4. Samspil mellem PDF.js og PDFium (målt på boksen i Node, uden tegning på skærm)

- **Koordinater:** Begge bruger PDF'ens brugerrum med origo nederst til venstre. For linje 5 på side 30 giver PDFiums FPDFPageObj_GetBounds (50,49; 707,91)–(290,64; 717,37), altså bredden 240,15. PDF.js giver grundlinjen (50; 710) og bredden 240,65. Forskellen er cirka 0,5 pt, fordi det er to forskellige bokse: glyfboks over for grundlinje og fremføring. Sidedrejning ændrer ikke objektkoordinater i brugerrummet. PDF.js' viewport ved 90° og skala 1,5 regner frem og tilbage konsistent (højst 0,03 pt), men det er kun et tjek af viewporten med sig selv. Anbefaling: PDFium-grænser i PDF-punkter oversættes til skærmen udelukkende med PDF.js' viewport. Afklares: CropBox forskudt fra origo og brugerenhed (UserUnit) skal med i korpus i trin 1.
- **Genindlæsning efter ændring (én kørsel pr. måling, ikke median):** For 60 sider og originalt 76 KB tager PDFium 9,5 ms for indlæs side, flyt billede og GenerateContent. Fuld gem tager 6,1 ms (137 KB), og inkrementel gem tager 1,4 ms (212 KB, fordi hele originalen ligger forrest). PDF.js indlæser og læser side 30 igen fra bytes på 24 ms (første indlæsning 117 ms inkl. opvarmning). Det er hurtigt nok til at genindlæse efter hver afsluttet handling. Afklares: den reelle tid for tegning på skærm i Electron og hukommelse ved store filer (50+ MB).
- **Fortryd:** To modeller virker begge. a) Kommandomønster med omvendte handlinger. Fjern og genindsæt samme objekthåndtag samt matrix tilbage er afprøvet og identisk. b) Byte-øjebliksbillede. Genåbning af en kopi i PDFium tager 0,6 ms for 137 KB. Anbefaling: kommandomønster som standard og øjebliksbillede for sjældne store handlinger. Afklares: fortryd af tekstrettelse (gem gammel tekst og font, kald SetText igen).
- **Gem sammen med annoteringer:** Afklares. PDF.js' saveDocument og PDFiums gem må ikke køre på hver sin kopi. Forslag til trin 1: i rette-tilstand ejer PDFium dokumentet, og PDF.js-annoteringer gemmes først (eller låses), før man går i rette-tilstand.

## 5. Holder tidsskønnene?

- **Trin 1 (2–3 uger): modsiges ikke.** Alle kald findes, og de afprøvede operationer og fortryd virker. Hovedarbejdet er brugerfladen (vælg, flyt, skalér, træf), koordinering af gem med PDF.js-annoteringer, kontrol af tilladelser og signaturadvarsel.
- **Trin 2 (2–4 uger): modsiges ikke, men planlæg 4 uger.** Selve rettelsen virker. Det tunge er fontdelen: at opdage manglende tegn (defekten i 02), vælge erstatningsfont, eventuelt subsette, advare og håndtere utagget ny tekst.
- **Forbehold:** PDF.js kørte i Node uden rigtig worker, og PDFium kørte uden worker. Samme bytes ligger både i PDF.js og i wasm-hukommelsen, og det har betydning ved store filer. Ny font skal følge med appen på Windows, og fontens licens (DejaVu/Bitstream Vera) skal i THIRD-PARTY-NOTICES.
- **Risici, der kan flytte skønnet:** PDF'er fra Word, Chrome og InDesign med linjer delt i mange objekter og TJ-kerning, fonte med særlig kodning og CJK, PDF'er, hvor GenerateContent ændrer klipning eller grafiktilstand, og hukommelse ved store filer. Afklares med flere korpusfiler i starten af trin 1.

## 6. Licenser

THIRD-PARTY-NOTICES er lagt i repoet med de fulde tekster for PDF.js (Apache-2.0), PDFium (BSD-3-Clause og Apache-2.0, som i PDFiums LICENSE-fil) og @embedpdf/pdfium (MIT). Afklares: PDFium-wasm indeholder tredjepartskode (fx FreeType, som er dobbeltlicenseret, så FTL vælges med kreditering, samt zlib, libjpeg-turbo, libpng, OpenJPEG og Little CMS). Den præcise liste skal hentes fra embedpdf's byggeopsætning og tilføjes i trin 1.

## 7. Placering

- Boksen: /workspace/bjorstrup-pdf/trin0/ (prototype, korpus, korpus/ud-resultater i ud/, logfiler i log/, billeder i billeder/)
- GitHub: grenen trin0-pdfium-prototype (ikke merget)
- Drev: D:\GoogleDrev\Grok\DATA projekt GROK\PROJEKT - Bjorstrup-PDF\Bjorstrup-PDF trin 0 rapport v1.0.md

## 8. Review

Review: Opus 5.5 ja. Sidste review blev gennemført 13.12.2026 med claude -p --model opus på rapport, proto.mjs og maaling.mjs som tekst uden hemmeligheder. Alle punkter mærket «skal rettes» er rettet i rapportteksten: konklusionerne er nedtonet, koordinatafvigelsen er rettet til cirka 0,5 pt, og signatur-, tagging- og fonthullerne er tilføjet. Disse kodepunkter fra reviewet er ikke rettet i prototypen og er noteret til trin 1: skippede trin tæller som ok, og manglende fejltjek og frigørelse af hukommelse i maaling.mjs. Hele reviewet ligger i opus-review-svar.md.
