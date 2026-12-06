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

!macro customInstall
  WriteRegStr SHELL_CONTEXT "Software\Classes\${BJPDF_PROGID}" "" "PDF document"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${BJPDF_PROGID}\DefaultIcon" "" "$appExe,0"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${BJPDF_PROGID}\shell" "" "open"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${BJPDF_PROGID}\shell\open" "" "Open with Bjorstrup-PDF"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${BJPDF_PROGID}\shell\open\command" "" '"$appExe" "%1"'
  WriteRegNone SHELL_CONTEXT "Software\Classes\.pdf\OpenWithProgids" "${BJPDF_PROGID}"
  DeleteRegValue SHELL_CONTEXT "Software\Classes\.pdf\OpenWithProgids" "${BJPDF_LEGACY_PROGID}"
  !insertmacro BJPDF_ClearOrphanDefault "${BJPDF_LEGACY_PROGID}" bjpdf_inst_legacy
  !insertmacro BJPDF_NotifyAssoc
!macroend

!macro customUnInstall
  DeleteRegValue SHELL_CONTEXT "Software\Classes\.pdf\OpenWithProgids" "${BJPDF_PROGID}"
  DeleteRegKey SHELL_CONTEXT "Software\Classes\${BJPDF_PROGID}"
  ReadRegStr $R9 SHELL_CONTEXT "Software\Classes\.pdf" ""
  StrCmp $R9 "${BJPDF_PROGID}" 0 bjpdf_un_not_default
    DeleteRegValue SHELL_CONTEXT "Software\Classes\.pdf" ""
  bjpdf_un_not_default:
  DeleteRegValue SHELL_CONTEXT "Software\Classes\.pdf\OpenWithProgids" "${BJPDF_LEGACY_PROGID}"
  !insertmacro BJPDF_ClearOrphanDefault "${BJPDF_LEGACY_PROGID}" bjpdf_un_legacy
  DeleteRegKey /ifempty SHELL_CONTEXT "Software\Classes\.pdf\OpenWithProgids"
  !insertmacro BJPDF_NotifyAssoc
!macroend
