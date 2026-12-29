; Egen filtilknytning uden at overskrive standardprogrammet for .pdf (F1).
; electron-builders APP_ASSOCIATE skriver Software\Classes\.pdf = <name>
; (hos Folio v1.00: "PDF document") og sletter ved afinstallation kun ProgID-nøglen,
; så standardværdien bliver hængende og peger på en ProgID, der ikke findes.
; Vi registrerer kun Bjorstrup-PDF.Document under OpenWithProgids.
; Nøglen Software\Classes\PDF document røres ikke (kan tilhøre et andet program).

!define BJPDF_PROGID "Bjorstrup-PDF.Document"
!define BJPDF_LEGACY_PROGID "PDF document"

!macro BJPDF_NotifyAssoc
  System::Call "shell32::SHChangeNotify(i,i,i,i) (0x08000000, 0x1000, 0, 0)"
!macroend

; Slet .pdf-standardværdien, hvis den peger på FILECLASS, og den ProgID-nøgle ikke findes.
!macro BJPDF_ClearOrphanDefault FILECLASS SKIP
  ReadRegStr $R9 SHELL_CONTEXT "Software\Classes\.pdf" ""
  StrCmp $R9 "${FILECLASS}" 0 ${SKIP}
    ClearErrors
    EnumRegKey $R8 SHELL_CONTEXT "Software\Classes\${FILECLASS}" 0
    IfErrors 0 ${SKIP}
    DeleteRegValue SHELL_CONTEXT "Software\Classes\.pdf" ""
  ${SKIP}:
!macroend

; Slet OpenWithProgids-værdien FILECLASS, kun hvis klassenøglen ikke findes (forældreløs v1.00-rest).
; Findes nøglen (et andet program bruger samme ProgID), røres værdien ikke.
!macro BJPDF_ClearOrphanOpenWith FILECLASS SKIP
  ClearErrors
  EnumRegKey $R8 SHELL_CONTEXT "Software\Classes\${FILECLASS}" 0
  IfErrors 0 ${SKIP}
    DeleteRegValue SHELL_CONTEXT "Software\Classes\.pdf\OpenWithProgids" "${FILECLASS}"
  ${SKIP}:
!macroend

!include "${BUILD_RESOURCES_DIR}\modules.nsh"

; Assisted installer, but always for the current user as before.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!ifndef BUILD_UNINSTALLER
!macro customPageAfterChangeDir
  !insertmacro BJM_PAGE
!macroend
!macro customInit
  !insertmacro BJM_INIT
!macroend
!endif

!macro customInstall
  WriteRegStr SHELL_CONTEXT "Software\Classes\${BJPDF_PROGID}" "" "PDF document"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${BJPDF_PROGID}\DefaultIcon" "" "$appExe,0"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${BJPDF_PROGID}\shell" "" "open"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${BJPDF_PROGID}\shell\open" "" "Open with Bjorstrup-PDF"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${BJPDF_PROGID}\shell\open\command" "" '"$appExe" "%1"'
  WriteRegNone SHELL_CONTEXT "Software\Classes\.pdf\OpenWithProgids" "${BJPDF_PROGID}"
  !insertmacro BJPDF_ClearOrphanOpenWith "${BJPDF_LEGACY_PROGID}" bjpdf_inst_legacy_ow
  !insertmacro BJPDF_ClearOrphanDefault "${BJPDF_LEGACY_PROGID}" bjpdf_inst_legacy
  !insertmacro BJPDF_NotifyAssoc
  !insertmacro BJM_INSTALL
!macroend

!macro customUnInstall
  !insertmacro BJM_UNINSTALL
  DeleteRegValue SHELL_CONTEXT "Software\Classes\.pdf\OpenWithProgids" "${BJPDF_PROGID}"
  DeleteRegKey SHELL_CONTEXT "Software\Classes\${BJPDF_PROGID}"
  ReadRegStr $R9 SHELL_CONTEXT "Software\Classes\.pdf" ""
  StrCmp $R9 "${BJPDF_PROGID}" 0 bjpdf_un_not_default
    DeleteRegValue SHELL_CONTEXT "Software\Classes\.pdf" ""
  bjpdf_un_not_default:
  !insertmacro BJPDF_ClearOrphanOpenWith "${BJPDF_LEGACY_PROGID}" bjpdf_un_legacy_ow
  !insertmacro BJPDF_ClearOrphanDefault "${BJPDF_LEGACY_PROGID}" bjpdf_un_legacy
  DeleteRegKey /ifempty SHELL_CONTEXT "Software\Classes\.pdf\OpenWithProgids"
  !insertmacro BJPDF_NotifyAssoc

  ; B6: spørg, om brugerens data (%APPDATA%\<produktnavn>) også skal slettes.
  ; Ikke ved opdatering; stille afinstallation (/S) beholder dataene (/SD IDNO).
  ; Den portable mappe ("<navn> Portable") røres ikke.
  !ifdef PRODUCT_NAME
  !if "${PRODUCT_NAME}" != ""
  ${ifNot} ${isUpdated}
    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Do you also want to delete your Bjorstrup-PDF data (recent files, settings and any saved signature)?$\r$\n$\r$\nChoose No to keep them." /SD IDNO IDNO bjpdf_un_keep_data
      ; $APPDATA skal pege på den aktuelle bruger; konteksten gendannes ud fra installationstypen.
      SetShellVarContext current
      ${if} $APPDATA != ""
        RMDir /r "$APPDATA\${PRODUCT_NAME}"
      ${endIf}
      ${if} $installMode == "all"
        SetShellVarContext all
      ${endIf}
    bjpdf_un_keep_data:
  ${endIf}
  !endif
  !endif
!macroend
