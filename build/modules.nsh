; Optional format modules in the NSIS installer.
; The NSIS build shipped with electron-builder has no working section flags, so the choice is kept in
; variables and shown on a custom page with a grouped, scrollable tree of check boxes.
; All work happens in BJM_INSTALL, called from customInstall after the old version has been removed.
; Layout: format-modules\<id> and format-modules\_engines\<engine> inside the installation folder.

!define BJM_DIR "format-modules"
!define BJM_KEY "Software\Bjorstrup-PDF\Modules"
!define BJM_KEEP "$INSTDIR.modules-keep"

!macro BJM_STOP_ENGINES
  ; A converter left running from this folder (crash or conversion in progress) locks the engine files.
  ; Only processes started from this installation are stopped, never the user's own LibreOffice.
  ${if} ${FileExists} "$INSTDIR\${BJM_DIR}\_engines\*.*"
    System::Call 'kernel32::SetEnvironmentVariableW(w "BJM_ENGINES", w "$INSTDIR\${BJM_DIR}\_engines\")'
    nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -C "Get-CimInstance Win32_Process | ? { $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith($$env:BJM_ENGINES, 'OrdinalIgnoreCase') } | % { Stop-Process -Id $$_.ProcessId -Force }"`
    Pop $0
    Sleep 500
  ${endif}
!macroend

!ifndef BUILD_UNINSTALLER
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "nsDialogs.nsh"
!include "StrContains.nsh"
!include "${BUILD_RESOURCES_DIR}\modules.generated.nsh"

Var bjmForced
Var bjmWanted
Var bjmHash
Var bjmMsi
Var bjmTemp
Var bjmError
Var bjmRoot
Var bjmTree
Var bjmDesc
Var bjmCount
Var bjmCaret
Var bjmAll
Var bjmForce
Var bjmTotal
Var bjmReady
Var bjmReadyEngines
Var bjmChoice

!macro BJM_INIT_ONE ID ON ENGINE DEFAULT
  ; One registry value per module. Modules that did not exist at the previous installation keep their default.
  !ifdef BJM_STANDALONE
    ; Portable use leaves the registry alone: what is in the folder is the current choice.
    StrCpy ${ON} ""
    ${if} ${FileExists} "$INSTDIR\${BJM_DIR}\*.*"
      StrCpy ${ON} 0
      ${if} ${FileExists} "$INSTDIR\${BJM_DIR}\${ID}\module.json"
        StrCpy ${ON} 1
      ${endif}
    ${endif}
  !else
    ReadRegStr ${ON} HKCU "${BJM_KEY}" "${ID}"
  !endif
  ${if} ${ON} S!= "0"
  ${andIf} ${ON} S!= "1"
    StrCpy ${ON} ${DEFAULT}
  ${endif}
!macroend

!macro BJM_FORCE_ONE ID ON ENGINE DEFAULT
  ${StrContains} $0 ",${ID}," $bjmForced
  ${if} $0 != ""
    StrCpy ${ON} 1
  ${else}
    StrCpy ${ON} 0
  ${endif}
!macroend


!macro BJM_INIT
  !ifndef BJM_STANDALONE
    ; Ask the old uninstaller to set the engines aside. Uninstallers run by older setups just delete them.
    ${if} ${FileExists} "$INSTDIR\${BJM_DIR}\_engines\*.*"
      FileOpen $0 "$INSTDIR\${BJM_DIR}\_engines\keep" w
      FileClose $0
    ${endif}
  !endif
  !insertmacro BJM_FOR_EACH_MODULE BJM_INIT_ONE
  ; /MODULES=text,word or /MODULES=none overrides everything.
  ClearErrors
  ${GetParameters} $R0
  ${GetOptions} $R0 "/MODULES=" $R1
  ${ifNot} ${Errors}
    StrCpy $bjmForced ",$R1,"
    !insertmacro BJM_FOR_EACH_MODULE BJM_FORCE_ONE
  ${endif}
!macroend

; SHA-256 of the file in $bjmMsi -> $bjmHash ("" on failure), using Windows CNG.
Function bjmSha256
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $7
  Push $8
  Push $9
  StrCpy $bjmHash ""
  System::Call 'kernel32::CreateFileW(w "$bjmMsi", i 0x80000000, i 1, p 0, i 3, i 0x08000000, p 0) p .r0'
  ${if} $0 != -1
    System::Call 'bcrypt::BCryptOpenAlgorithmProvider(*p .r1, w "SHA256", p 0, i 0) i .r9'
    ${if} $9 == 0
      System::Call 'bcrypt::BCryptCreateHash(p r1, *p .r2, p 0, i 0, p 0, i 0, i 0) i .r9'
      ${if} $9 == 0
        System::Alloc 1048576
        Pop $3
        System::Alloc 32
        Pop $4
        StrCpy $8 1
        ${do}
          System::Call 'kernel32::ReadFile(p r0, p r3, i 1048576, *i .r5, p 0) i .r9'
          ${if} $9 == 0
            StrCpy $8 0
            ${break}
          ${endif}
          ${if} $5 == 0
            ${break}
          ${endif}
          System::Call 'bcrypt::BCryptHashData(p r2, p r3, i r5, i 0) i .r9'
          ${if} $9 != 0
            StrCpy $8 0
            ${break}
          ${endif}
        ${loop}
        ${if} $8 == 1
          System::Call 'bcrypt::BCryptFinishHash(p r2, p r4, i 32, i 0) i .r9'
          ${if} $9 == 0
            ${for} $6 0 31
              IntOp $7 $4 + $6
              System::Call '*$7(&i1 .r7)'
              IntOp $7 $7 & 0xFF
              IntFmt $7 "%02x" $7
              StrCpy $bjmHash "$bjmHash$7"
            ${next}
          ${endif}
        ${endif}
        System::Free $3
        System::Free $4
        System::Call 'bcrypt::BCryptDestroyHash(p r2)'
      ${endif}
      System::Call 'bcrypt::BCryptCloseAlgorithmProvider(p r1, i 0)'
    ${endif}
    System::Call 'kernel32::CloseHandle(p r0)'
  ${endif}
  Pop $9
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; ---- Selection page ----
; Inserts $R1 under $R0 and returns the item in $R2.
Function bjmInsert
  System::Call '*(p R0, p 0xFFFF0002, i 0x1, p 0, i 0, i 0, w R1, i 0, i 0, i 0, i 0, p 0) p .R3'
  System::Call 'user32::SendMessageW(p $bjmTree, i 0x1132, p 0, p R3) p .R2'
  System::Free $R3
FunctionEnd

; Sets the check box of item $R2 to $R4.
Function bjmSetCheck
  ${if} $R4 == 1
    StrCpy $R5 0x2000
  ${else}
    StrCpy $R5 0x1000
  ${endif}
  System::Call '*(i 0x8, p R2, i R5, i 0xF000, p 0, i 0, i 0, i 0, i 0, p 0) p .R3'
  System::Call 'user32::SendMessageW(p $bjmTree, i 0x113F, p 0, p R3)'
  System::Free $R3
FunctionEnd

; Reads the check box of item $R2 into $R4.
Function bjmGetCheck
  System::Call 'user32::SendMessageW(p $bjmTree, i 0x1127, p R2, p 0xF000) i .R4'
  IntOp $R4 $R4 & 0xF000
  ${if} $R4 = 0x2000
    StrCpy $R4 1
  ${else}
    StrCpy $R4 0
  ${endif}
FunctionEnd

!macro BJM_SET H ON
  StrCpy $R2 ${H}
  StrCpy $R4 ${ON}
  Call bjmSetCheck
!macroend

!macro BJM_ADD_GROUP H LABEL
  StrCpy $R0 0xFFFF0000
  StrCpy $R1 "${LABEL}"
  Call bjmInsert
  StrCpy ${H} $R2
!macroend

!macro BJM_ADD_ITEM G H ON LABEL
  StrCpy $R0 ${G}
  StrCpy $R1 "${LABEL}"
  Call bjmInsert
  StrCpy ${H} $R2
!macroend

!macro BJM_END_GROUP H GON
  System::Call 'user32::SendMessageW(p $bjmTree, i 0x1102, p 2, p ${H})'
!macroend

!macro BJM_SYNC_GROUP H GON
  StrCpy $bjmAll 1
  StrCpy $bjmForce ""
  ${if} $bjmReady == 1
    StrCpy $R2 ${H}
    Call bjmGetCheck
    ${if} $R4 != ${GON}
      StrCpy $bjmForce $R4
    ${endif}
  ${endif}
!macroend

!macro BJM_SYNC_ITEM H ON
  ${if} $bjmReady != 1
    !insertmacro BJM_SET ${H} ${ON}
  ${elseIf} $bjmForce S!= ""
    StrCpy ${ON} $bjmForce
    !insertmacro BJM_SET ${H} ${ON}
  ${else}
    StrCpy $R2 ${H}
    Call bjmGetCheck
    StrCpy ${ON} $R4
  ${endif}
  ${if} ${ON} == 1
    IntOp $bjmTotal $bjmTotal + 1
  ${else}
    StrCpy $bjmAll 0
  ${endif}
!macroend

!macro BJM_SYNC_END H GON
  StrCpy ${GON} $bjmAll
  StrCpy $R2 ${H}
  Call bjmGetCheck
  ${if} $R4 != ${GON}
    !insertmacro BJM_SET ${H} ${GON}
  ${endif}
!macroend

!macro BJM_DESCRIBE H TEXT
  ${if} $bjmCaret == ${H}
    ${NSD_SetText} $bjmDesc "${TEXT}"
  ${endif}
!macroend

; The tree reports clicks before the check box changes, so its state is read on a short timer.
; Check boxes can only be set once the tree is visible, which the first tick does.
Function bjmSync
  StrCpy $bjmTotal 0
  !insertmacro BJM_TREE_SYNC
  StrCpy $bjmReady 1
  ${NSD_GetText} $bjmCount $R6
  StrCpy $R7 "$bjmTotal selected"
  ${if} $R6 != $R7
    ${NSD_SetText} $bjmCount $R7
  ${endif}
  System::Call 'user32::SendMessageW(p $bjmTree, i 0x110A, p 9, p 0) p .R6'
  ${if} $R6 != $bjmCaret
    StrCpy $bjmCaret $R6
    !insertmacro BJM_TREE_DESCRIBE
  ${endif}
FunctionEnd

!macro BJM_PAGE
Function bjmPageShow
  ${if} ${isUpdated}
    Abort
  ${endif}
  !insertmacro MUI_HEADER_TEXT "Additional file formats" "PDF is always included. Choose the other formats you want to open."
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateLabel} 0 0 100% 20u "Only the formats you select are installed. You can change this later by running setup again."
  Pop $0
  ${NSD_InitCommonControlsEx} 0x2
  nsDialogs::CreateControl SysTreeView32 ${DEFAULT_STYLES}|${WS_TABSTOP}|0x27 ${WS_EX_CLIENTEDGE} 0 22u 100% 78u ""
  Pop $bjmTree
  ; TVS_CHECKBOXES must be added after the control is created.
  ${NSD_AddStyle} $bjmTree 0x100
  SendMessage $bjmTree 0x111C 0 0 $0
  IntOp $0 $0 + 4
  SendMessage $bjmTree 0x111B $0 0
  ${NSD_CreateLabel} 0 104u 100% 26u "Select a format to read about it. Use Space to tick or clear it."
  Pop $bjmDesc
  ${NSD_CreateLabel} 0 131u 100% 9u ""
  Pop $bjmCount
  StrCpy $bjmCaret 0
  StrCpy $bjmReady 0
  !insertmacro BJM_TREE_FILL
  ; Expanding groups scrolls down; start at the top.
  System::Call 'user32::SendMessageW(p $bjmTree, i 0x110A, p 0, p 0) p .r0'
  System::Call 'user32::SendMessageW(p $bjmTree, i 0x110B, p 9, p r0)'
  System::Call 'user32::SendMessageW(p $bjmTree, i 0x110B, p 5, p r0)'
  StrCpy $bjmCaret $0
  GetDlgItem $0 $HWNDPARENT 1
  ${NSD_SetText} $0 "$(^InstallBtn)"
  ; This is the first page the user sees.
  GetDlgItem $0 $HWNDPARENT 3
  EnableWindow $0 0
  ${NSD_SetFocus} $bjmTree
  ${NSD_CreateTimer} bjmSync 100
  nsDialogs::Show
FunctionEnd

Function bjmPageLeave
  ${NSD_KillTimer} bjmSync
  Call bjmSync
FunctionEnd

  Page custom bjmPageShow bjmPageLeave
!macroend

!macro BJM_WANT_ONE ID ON ENGINE DEFAULT
  !if "${ENGINE}" != ""
  ${if} ${ON} == 1
    StrCpy $bjmWanted "$bjmWanted,${ENGINE},"
  ${endif}
  !endif
!macroend

!macro BJM_TRY_LOCAL FILE HASH
  ${if} $bjmMsi == ""
  ${andIf} ${FileExists} "${FILE}"
    StrCpy $bjmMsi "${FILE}"
    DetailPrint "Checking ${FILE}"
    Call bjmSha256
    ${if} $bjmHash != "${HASH}"
      StrCpy $bjmMsi ""
      StrCpy $bjmError "The file ${FILE} does not match the expected checksum."
    ${endif}
  ${endif}
!macroend

!macro BJM_DOWNLOAD URL FILE HASH NAME MB
  ${if} $bjmMsi == ""
  ${andIf} $bjmError != "cancelled"
    Delete "${FILE}"
    DetailPrint "Downloading ${NAME} (${MB} MB)"
    inetc::get /CAPTION "Downloading ${NAME}" /CONNECTTIMEOUT 30 /RECEIVETIMEOUT 120 /NOCOOKIES "${URL}" "${FILE}" /END
    Pop $0
    ${if} $0 == "OK"
      StrCpy $bjmMsi "${FILE}"
      DetailPrint "Checking the download"
      Call bjmSha256
      ${if} $bjmHash != "${HASH}"
        StrCpy $bjmMsi ""
        Delete "${FILE}"
        StrCpy $bjmError "The downloaded file did not match the expected checksum."
      ${endif}
    ${else}
      Delete "${FILE}"
      ${if} $0 == "Cancelled"
        StrCpy $bjmError "cancelled"
      ${else}
        StrCpy $bjmError "${NAME} could not be downloaded ($0)."
      ${endif}
    ${endif}
  ${endif}
!macroend

!macro BJM_ENGINE ID K
  StrCpy $R5 "$INSTDIR\${BJM_DIR}\_engines\${ID}"
  ${StrContains} $0 ",${ID}," $bjmWanted
  ${if} $0 != ""
    CreateDirectory "$INSTDIR\${BJM_DIR}\_engines"
    !ifndef BJM_STANDALONE
    ; Reuse the engine kept from the previous installation.
    ${if} ${FileExists} "${BJM_KEEP}\${ID}\bjpdf-${${K}_VERSION}.ok"
      Rename "${BJM_KEEP}\${ID}" "$R5"
    ${endif}
    !endif
    ${ifNot} ${FileExists} "$R5\bjpdf-${${K}_VERSION}.ok"
      bjm_retry_${ID}:
      StrCpy $bjmError ""
      StrCpy $bjmMsi ""
      ; Short temporary folder, because Windows Installer is limited to 260 characters.
      StrCpy $bjmTemp "$INSTDIR\_bjm"
      RMDir /r "$R5"
      RMDir /r "$bjmTemp"
      StrCpy $1 "$INSTDIR" 3
      ${DriveSpace} "$1" "/D=F /S=M" $2
      StrLen $1 "$INSTDIR"
      ${if} $1 > 120
        StrCpy $bjmError "The path to this folder is too long for ${${K}_NAME}. Use a shorter folder path."
      ${elseIf} $2 != ""
      ${andIf} $2 < ${${K}_FREE_MB}
        StrCpy $bjmError "There is not enough free disk space. ${${K}_NAME} needs about ${${K}_FREE_MB} MB during installation."
      ${else}
        !insertmacro BJM_TRY_LOCAL "$EXEDIR\${${K}_FILE}" "${${K}_SHA256}"
        !insertmacro BJM_TRY_LOCAL "$EXEDIR\${${K}_ALTFILE}" "${${K}_SHA256}"
        !insertmacro BJM_DOWNLOAD "${${K}_URL1}" "$INSTDIR\${BJM_DIR}\_engines\${ID}.msi" "${${K}_SHA256}" "${${K}_NAME}" "${${K}_MB}"
        !insertmacro BJM_DOWNLOAD "${${K}_URL2}" "$INSTDIR\${BJM_DIR}\_engines\${ID}.msi" "${${K}_SHA256}" "${${K}_NAME}" "${${K}_MB}"
      ${endif}
      ${if} $bjmMsi != ""
        StrCpy $bjmError ""
        DetailPrint "Unpacking ${${K}_NAME}. This can take a few minutes."
        CreateDirectory "$bjmTemp"
        ; An administrative image only unpacks files: nothing is registered in Windows.
        ${for} $3 1 40
          ClearErrors
          ExecWait '"$SYSDIR\msiexec.exe" /a "$bjmMsi" /qn /norestart TARGETDIR="$bjmTemp"' $4
          ${if} ${Errors}
            StrCpy $4 "start"
          ${endif}
          ${if} $4 != 1618
            ${break}
          ${endif}
          DetailPrint "Waiting for another installation to finish"
          Sleep 3000
        ${next}
        StrCpy $bjmRoot ""
        ${if} ${FileExists} "$bjmTemp\program\soffice.com"
          StrCpy $bjmRoot "$bjmTemp"
        ${elseIf} ${FileExists} "$bjmTemp\${${K}_NAME}\program\soffice.com"
          StrCpy $bjmRoot "$bjmTemp\${${K}_NAME}"
        ${endif}
        ${if} $4 == 0
        ${andIf} $bjmRoot != ""
          ; Fonts and runtime libraries that a normal installation puts in Windows stay private here.
          ${if} ${FileExists} "$bjmTemp\Fonts\*.*"
            CreateDirectory "$bjmRoot\share\fonts\truetype"
            CopyFiles /SILENT "$bjmTemp\Fonts\*.*" "$bjmRoot\share\fonts\truetype"
          ${endif}
          ${if} ${FileExists} "$bjmTemp\System64\*.*"
            CopyFiles /SILENT "$bjmTemp\System64\*.dll" "$bjmRoot\program"
          ${endif}
          ${if} $bjmRoot == $bjmTemp
            RMDir /r "$bjmTemp\Fonts"
            RMDir /r "$bjmTemp\System64"
          ${endif}
          Delete "$bjmRoot\*.msi"
          FileOpen $5 "$bjmRoot\bjpdf-${${K}_VERSION}.ok" w
          FileWrite $5 "${${K}_SHA256}"
          FileClose $5
          ; Virus scanners may hold new files for a moment.
          ${for} $3 1 6
            ClearErrors
            Rename "$bjmRoot" "$R5"
            ${ifNot} ${Errors}
              ${break}
            ${endif}
            ${if} $3 == 6
              StrCpy $bjmError "${${K}_NAME} could not be moved into place."
            ${else}
              Sleep 2000
            ${endif}
          ${next}
        ${else}
          StrCpy $bjmError "${${K}_NAME} could not be unpacked (code $4)."
        ${endif}
        RMDir /r "$bjmTemp"
      ${endif}
      Delete "$INSTDIR\${BJM_DIR}\_engines\${ID}.msi"
      ${if} $bjmError != ""
      ${andIf} $bjmError != "cancelled"
        MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$bjmError$\r$\n$\r$\nChoose Retry to try again, or Cancel to continue without the formats that need ${${K}_NAME}.$\r$\n$\r$\nYou can also download ${${K}_FILE} yourself and place it next to this setup file:$\r$\n${${K}_URL2}" /SD IDCANCEL IDRETRY bjm_retry_${ID}
      ${endif}
    ${endif}
      ${if} ${FileExists} "$R5\bjpdf-${${K}_VERSION}.ok"
      StrCpy $bjmReadyEngines "$bjmReadyEngines,${ID},"
    !ifndef BJM_STANDALONE
    ${elseIf} ${FileExists} "${BJM_KEEP}\${ID}\*.*"
      ; A newer engine could not be fetched: keep using the previous one.
      RMDir /r "$R5"
      Rename "${BJM_KEEP}\${ID}" "$R5"
      ${if} ${FileExists} "$R5\*.*"
        StrCpy $bjmReadyEngines "$bjmReadyEngines,${ID},"
      ${endif}
    !endif
    ${endif}
  !ifdef BJM_STANDALONE
  ${else}
    RMDir /r "$R5"
  !endif
${endif}
!macroend

!macro BJM_INSTALL_ONE ID ON ENGINE DEFAULT
  StrCpy $bjmChoice ${ON}
  !ifdef BJM_STANDALONE
    RMDir /r "$INSTDIR\${BJM_DIR}\${ID}"
  !endif
  ${if} ${ON} == 1
    !if "${ENGINE}" != ""
      ${StrContains} $0 ",${ENGINE}," $bjmReadyEngines
      ${if} $0 == ""
        StrCpy ${ON} 0
      ${endif}
    !endif
  ${endif}
  ${if} ${ON} == 1
    SetOutPath "$INSTDIR\${BJM_DIR}\${ID}"
    File /r "${PROJECT_DIR}\dist-modules\${ID}\*.*"
    SetOutPath "$INSTDIR"
  ${endif}
  !ifndef BJM_STANDALONE
    ; The user's choice is remembered even after a failed download, so the next update tries again.
    WriteRegStr HKCU "${BJM_KEY}" "${ID}" $bjmChoice
  !endif
!macroend

!macro BJM_INSTALL
  SetDetailsPrint both
  StrCpy $bjmWanted ""
  StrCpy $bjmReadyEngines ""
  !insertmacro BJM_FOR_EACH_MODULE BJM_WANT_ONE
  !insertmacro BJM_FOR_EACH_ENGINE BJM_ENGINE
  !ifndef BJM_STANDALONE
    RMDir /r "${BJM_KEEP}"
  !endif
  !insertmacro BJM_FOR_EACH_MODULE BJM_INSTALL_ONE
  RMDir "$INSTDIR\${BJM_DIR}\_engines"
  RMDir "$INSTDIR\${BJM_DIR}"
  SetDetailsPrint none
!macroend
!endif

!ifndef BJM_STANDALONE
!ifndef BUILD_UNINSTALLER
Function .onGUIEnd
  Delete "$INSTDIR\${BJM_DIR}\_engines\keep"
FunctionEnd
!endif
!macro BJM_UNINSTALL
  ; The app is closed by now: stop converters left running from this folder, so the files are not locked.
  !insertmacro BJM_STOP_ENGINES
  ${if} ${isUpdated}
    ; Keep large engines while the old installation is replaced.
    ${if} ${FileExists} "$INSTDIR\${BJM_DIR}\_engines\keep"
      Delete "$INSTDIR\${BJM_DIR}\_engines\keep"
      RMDir /r "${BJM_KEEP}"
      Rename "$INSTDIR\${BJM_DIR}\_engines" "${BJM_KEEP}"
    ${endif}
  ${else}
    RMDir /r "$INSTDIR\${BJM_DIR}"
    RMDir /r "${BJM_KEEP}"
    DeleteRegKey HKCU "${BJM_KEY}"
    DeleteRegKey /ifempty HKCU "Software\Bjorstrup-PDF"
  ${endif}
!macroend
!endif
