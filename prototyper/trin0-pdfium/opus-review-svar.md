# Review af Bjorstrup-PDF trin 0 rapport v1.0

Rapporten konkluderer mere, end målingerne kan bære. De vigtigste problemer er «alle trin lykkedes», koordinatpræcisionen og grundlaget for tidsskønnet. Jeg har kun læst den tekst og kode, du sendte. Intet er kørt eller efterprøvet på boksen.

1. **[skal rettes] Afsnit 1.1, «alle trin lykkedes på alle 7 korpusfiler», er forkert.** Tabellen har 8 filer (05a og 05b). Tre af dem gav ikke det ønskede resultat: 02 fik en tegndefekt, 05a blev ændret trods restriktionen, og i 04 blev signaturen brudt. Skriv i stedet «kørte uden fejl» og angiv afvigelserne pr. fil.

2. **[skal rettes] proto.mjs melder `ok: true` på trin, der ikke er efterprøvet.**
   - `moveFirstImage` og `deleteSecondImage` returnerer `{skipped: ...}`, og StepLog tæller det som ok. 01–05 har efter korpusbeskrivelsen ingen billeder, så «flyt/slet ok» er kun afprøvet på 06 og 07.
   - `verifySaved` og `verifyInMemoryText` beregner `expectedTextsFound` og `contains*`, men fejler aldrig, når en tekst mangler.
   - Skippede trin skal markeres særskilt, og manglende tekster skal give `fail`.

3. **[skal rettes] «Afvigelse højst 0,03 pt» måler noget andet, end rapporten siger.** maaling.mjs regner kun PDF.js' egen viewport frem og tilbage. Det er et selvkonsistenstjek plus afrunding til 0,1 px.
   - Den reelle sammenligning mellem PDFium og PDF.js afviger ca. 0,5 pt: venstre kant 50,49 mod 50, bredde 240,15 mod 240,65.
   - Lodret sammenlignes glyfboks med grundlinje, altså to forskellige referencebokse.
   - Rotationstesten er tautologisk. `FPDFPage_SetRotation` ændrer aldrig objektkoordinater. En rigtig test fører PDFium-bounds og PDF.js' tekstposition gennem samme roterede viewport og sammenligner dem.

4. **[skal rettes] Tallet «PDFium (ret, GenerateContent) 9,5 ms» passer ikke til koden.** maaling.mjs retter ingen tekst. Den flytter kun et billede, og tiden inkluderer `FPDF_LoadPage`. Kommentaren «ret linje på side 30» er misvisende.
   - Rapporten bør også nævne originalens størrelse (`original_bytes` måles, men rapporteres ikke). Ellers ser inkrementel gem på 212 KB større end fuld gem på 137 KB mærkeligt ud.
   - Hver måling er én kørsel med opvarmning. Brug medianen af N kørsler.

5. **[skal rettes] Afsnit 1.2 modsiger afsnit 2.2.** «Alle kald er med, mangler kun tagging og subset» passer ikke med 2.2 punkt 3–5: der er intet glyftjek, ingen kopiering af objekter og ingen håndhævelse af tilladelser.
   - Glyftjekket er selve kernen i risikoen for trin 2, og det er ikke afprøvet. `GetGlyphWidth` giver typisk .notdef-bredden (ofte ikke 0), så den er upålidelig.
   - Ved en subset-font med Identity-H og uden cmap kan Unicode→GID give forkerte glyffer, ikke kun tomme kasser.
   - Afprøv detektionen, fx rundtur med SetText → GetText, eller glyfstien, før skønnet for trin 2 kaldes holdbart.

6. **[skal rettes] Anbefalingen for signerede filer mangler et vigtigt led.** «Gem som ny fil» med fuld gem bevarer /Sig-feltets /V med en forældet ByteRange. Den nye fil viser derfor en *brudt* underskrift. Kopien bør fjerne signaturværdien eller feltet, eller i det mindste advare tydeligt om det.
   - «Læsere viser som ugyldige» ved inkrementel gem afhænger af læseren. Efterprøv det i Acrobat.
   - Certificerede signaturer (DocMDP) mangler i korpus.

7. **[skal rettes] Korpus er for venligt til at bekræfte trin 2.** Filerne er lavet med pdf-lib og LibreOffice, hvor én linje svarer til ét tekstobjekt.
   - PDF'er fra Word, Chrome og InDesign splitter linjer i mange objekter og TJ-kerning. `FPDFText_SetText` mister TJ-mellemrum og tegnafstand.
   - Tekst inde i Form XObjects bliver ikke fundet, fordi `findObjects` kun ser på øverste niveau.
   - Tilføj sådanne «rigtige» filer, før 4 uger lægges fast.

8. **[skal rettes] Tagging-risikoen er kun halvt beskrevet.** Sletter man et objekt med MCID, efterlader det en dinglende MCR i StructTree. Ny, utagget tekst i en fil med Marked=true bryder PDF/UA, medmindre den mærkes som Artifact. Begge dele hører til i 2.2 punkt 1.

9. **[kan overvejes] Tilladelser.** For et dokument, der er åbnet med ejerkode, returnerer `FPDF_GetDocPermissions` alle rettigheder. Tjek, om wrapperen har `FPDF_GetDocUserPermissions`, og brug den til restriktionstjekket.

10. **[kan overvejes] Fonten.**
    - `DEJAVU_PATH` er en Linux-systemsti, men appen kører på Windows (D:\-stien i afsnit 7). Fonten skal derfor følge med appen, og DejaVu/Bitstream Vera-licensen skal med i THIRD-PARTY-NOTICES.
    - Tjek, om hver redigeringssession indlejrer endnu en fuld kopi af fonten. Så er «+420 KB pr. dokument» for lavt sat.

11. **[kan overvejes] Fortryd med objekthåndtag kræver regler for ejerskab.**
    - Et fjernet objekt må ikke destrueres (`Destroy`), før fortryd-posten kasseres.
    - Håndtag bliver ugyldige ved `FPDF_ClosePage`, og maaling.mjs lukker sider.
    - «Identisk» dækker kun type, tekst, font, MCID, bounds og matrix, ikke indholdsstrøm eller billeddata.
    - Fortryd af tekst via SetText giver ikke originalen tilbage, fordi TJ-kerningen er tabt (jf. punkt 7).

12. **[kan overvejes] Grundlaget for tidsskønnet.** Prototypen har ingen brugerflade, ingen Electron, ingen worker og ingen IPC, og rapporten siger selv, at det er hovedarbejdet. Skriv «trin 0 modsiger ikke skønnet» frem for «holder».
    - Nævn også, at PDFium bør køre i en worker.
    - Samme bytes ligger i både PDF.js og wasm-heapen. Det skal med i hukommelsesvurderingen for 50+ MB-filer.

13. **[kan overvejes] Fejl i maaling.mjs.**
    - Der er ingen fejltjek: `d == 0`, returværdien fra gem og `size == 0` håndteres ikke.
    - `load()` frigør aldrig databufferen (`p` og `r2.p`).
    - PDF.js kører i Node med fake worker, så tiderne kan ikke overføres direkte til Electron.

14. **[kan overvejes] Mindre fejl i proto.mjs.**
    - Advarslen i `replaceText` gives kun ved indlejret font. Ikke-indlejret Helvetica/WinAnsi fejler lige så stille for tegn uden for WinAnsi.
    - Cachede tekstsider for andre sider end side 1 bliver forældede efter `GenerateContent`.

15. **[kan overvejes] Licenser.** FreeType er dobbeltlicenseret (FTL/GPLv2). Skriv eksplicit, at der vælges FTL med den krævede kreditering.
