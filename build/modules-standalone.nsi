; Standalone setup that puts format modules next to the portable or unpacked app.
; Built by scripts/build-module-setup.mjs. Writes only to the format-modules folder beside itself.
Unicode true
SetCompressor /SOLID lzma
RequestExecutionLevel user
ManifestDPIAware true
!define BJM_STANDALONE
!include "MUI2.nsh"
!include "LogicLib.nsh"
!define isUpdated '1 == 2'
!define MUI_ICON "${BUILD_RESOURCES_DIR}\icon.ico"
!define MUI_FINISHPAGE_NOAUTOCLOSE
Name "Bjorstrup-PDF format modules"
Caption "Bjorstrup-PDF format modules"
BrandingText "Bjorstrup-PDF ${VERSION}"
OutFile "${OUT_FILE}"
!include "${BUILD_RESOURCES_DIR}\modules.nsh"
!insertmacro BJM_PAGE
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TITLE "Format modules are ready"
!define MUI_FINISHPAGE_TEXT "The selected formats are in the folder:$\r$\n$INSTDIR\${BJM_DIR}$\r$\n$\r$\nKeep this folder next to Bjorstrup-PDF. Delete the folder to remove all extra formats."
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  StrCpy $INSTDIR $EXEDIR
  ; The setup file itself may be named Bjorstrup-PDF-..., so look for the app or the portable exe only.
  ${ifNot} ${FileExists} "$INSTDIR\Bjorstrup-PDF.exe"
  ${andIfNot} ${FileExists} "$INSTDIR\Bjorstrup-PDF-*-portable.exe"
    MessageBox MB_OK|MB_ICONSTOP "Place this setup in the same folder as Bjorstrup-PDF and run it again." /SD IDOK
    SetErrorLevel 2
    Quit
  ${endif}
  !insertmacro BJM_INIT
FunctionEnd

Section
  !insertmacro BJM_STOP_ENGINES
  !insertmacro BJM_INSTALL
SectionEnd
