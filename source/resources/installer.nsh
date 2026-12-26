; The window captions use the visible name without changing the install identity.
!macro customHeader
  Caption "${UNINSTALL_DISPLAY_NAME}"
  UninstallCaption "${UNINSTALL_DISPLAY_NAME}"
!macroend

!macro customInstallMode
  !ifndef BUILD_UNINSTALLER
    !echo "RINNE_NSIS_CURRENT_USER_MODE"
    StrCpy $isForceCurrentInstall "1"
  !endif
!macroend

; 陪听's recording helper runs by itself: ask it to close (it saves the song in hand first), wait up to ten
; seconds, and take away its startup entry. The names are those of the backend's listen_together folder.
!macro rinneRemoveListenHelper
  StrCpy $R1 0
  ${Do}
    FindWindow $R0 "RinneListenTogetherManaged"
    ${If} $R0 == 0
      ${ExitDo}
    ${EndIf}
    ${If} $R1 == 0
      SendMessage $R0 0x0010 0 0 /TIMEOUT=5000
    ${EndIf}
    Sleep 500
    IntOp $R1 $R1 + 1
  ${LoopUntil} $R1 >= 20
  SetShellVarContext current
  Delete "$SMSTARTUP\Rinne Listen Together.lnk"
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    !insertmacro rinneRemoveListenHelper
    ; NSIS cannot remove the process's current directory.
    SetOutPath "$TEMP"
    RMDir "$INSTDIR"
    ClearErrors
  ${EndIf}
!macroend

; The app has to be closed before its files are replaced or removed. electron-builder's own check starts its tools
; through %SYSTEMROOT%, which nsExec does not expand, so it never sees a running app. This one asks the user to quit
; from the tray and never closes anything itself; a silent run gives up with exit code 2.
!include "${__FILEDIR__}\installer-locales.nsh"

; Leaves 0 in $R0 when the app is running for the current user.
!macro rinneFindRunningApp
  nsExec::Exec /TIMEOUT=20000 `"$SYSDIR\cmd.exe" /d /s /c ""$SYSDIR\tasklist.exe" /FI "USERNAME eq %USERNAME%" /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FO CSV /NH | "$SYSDIR\find.exe" /I "${APP_EXECUTABLE_FILENAME}""`
  Pop $R0
!macroend

; Used by the installer and the uninstaller in place of electron-builder's check.
!macro customCheckAppRunning
  !insertmacro rinneFindRunningApp
  ${If} $R0 == 0
  ${AndIf} ${isUpdated}
    ; The updater starts the installer when the app's main process has exited; its other processes, which share
    ; the program name, may need a moment longer. Look again once a second, 20 times.
    StrCpy $R1 0
    ${DoWhile} $R1 < 20
      Sleep 1000
      !insertmacro rinneFindRunningApp
      ${If} $R0 != 0
        ${ExitDo}
      ${EndIf}
      IntOp $R1 $R1 + 1
    ${Loop}
  ${EndIf}
  ${DoWhile} $R0 == 0
    ; The page language is already known for interactive installs. Before a choice or during silent runs,
    ; use the Windows display language as the default (4: Chinese, 17: Japanese).
    ${If} ${Silent}
      System::Call 'kernel32::GetUserDefaultUILanguage() i .R1'
    ${Else}
      StrCpy $R1 $LANGUAGE
    ${EndIf}
    IntOp $R1 $R1 & 0x3FF
    ${If} $R1 == 4
      StrCpy $R2 "${RINNE_STILL_RUNNING_ZH}"
    ${ElseIf} $R1 == 17
      StrCpy $R2 "${RINNE_STILL_RUNNING_JA}"
    ${Else}
      StrCpy $R2 "${RINNE_STILL_RUNNING_EN}"
    ${EndIf}
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$R2" /SD IDCANCEL IDRETRY rinneCheckAgain
    SetErrorLevel 2
    Quit
    rinneCheckAgain:
    !insertmacro rinneFindRunningApp
  ${Loop}
!macroend

; Stop before multi-user setup and before any installation section.
!ifndef BUILD_UNINSTALLER

!macro preInit
  SetRegView 64
  ClearErrors
  ReadRegDWORD $R0 HKLM "SYSTEM\CurrentControlSet\Control\CI\Policy" "VerifiedAndReputablePolicyState"
  ${If} ${Errors}
    StrCpy $R0 0
  ${EndIf}
  ClearErrors
  SetRegView lastused
  !if "${APP_ID}" == "com.rinneeden.firstruntest"
    ReadEnvStr $R1 "RINNE_TEST_SAC_STATE"
    ${If} $R1 == "0"
    ${OrIf} $R1 == "1"
    ${OrIf} $R1 == "2"
      StrCpy $R0 $R1
    ${EndIf}
  !endif
  ${If} $R0 == 1
    System::Call 'kernel32::GetUserDefaultUILanguage() i .R1'
    IntOp $R1 $R1 & 0x3FF
    ${If} $R1 == 4
      StrCpy $R2 "${RINNE_SAC_INSTALL_ZH}"
    ${ElseIf} $R1 == 17
      StrCpy $R2 "${RINNE_SAC_INSTALL_JA}"
    ${Else}
      StrCpy $R2 "${RINNE_SAC_INSTALL_EN}"
    ${EndIf}
    ${If} ${isUpdated}
      MessageBox MB_OK|MB_ICONEXCLAMATION "$R2"
    ${Else}
      MessageBox MB_OK|MB_ICONEXCLAMATION "$R2" /SD IDOK
    ${EndIf}
    SetErrorLevel 3
    Quit
  ${EndIf}
!macroend
!endif

!ifndef BUILD_UNINSTALLER
Var rinnePreviousLanguage

; The old uninstaller removes files in $INSTDIR before the new payload is extracted.
!macro customInit
  StrCpy $rinnePreviousLanguage ""
  ${If} ${isUpdated}
    ClearErrors
    FileOpen $R9 "$INSTDIR\installer-language.txt" r
    ${IfNot} ${Errors}
      FileRead $R9 $rinnePreviousLanguage
      FileClose $R9
    ${EndIf}
    ClearErrors
  ${EndIf}
!macroend
!endif

; The language picked on the installer's first page ($LANGUAGE, an LCID such as 2052, 1033 or 1041), for the client
; to use as its first window language. Only a first install writes it: a silent update keeps the earlier pick, and a
; language chosen in the app always comes before this file.
!macro customInstall
  StrCpy $R8 $LANGUAGE
  ${If} ${isUpdated}
    StrCpy $R8 $rinnePreviousLanguage
  ${ElseIf} ${Silent}
    StrCpy $R8 ""
  ${EndIf}
  ${If} $R8 == "2052"
  ${OrIf} $R8 == "1033"
  ${OrIf} $R8 == "1041"
    ClearErrors
    FileOpen $R9 "$INSTDIR\installer-language.txt" w
    ${IfNot} ${Errors}
      FileWrite $R9 "$R8"
      FileClose $R9
    ${EndIf}
  ${EndIf}
!macroend
