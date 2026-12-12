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

!macro customUnInstall
  ${IfNot} ${isUpdated}
    ; NSIS cannot remove the process's current directory.
    SetOutPath "$TEMP"
    RMDir "$INSTDIR"
    ClearErrors
  ${EndIf}
!macroend

; The app has to be closed before its files are replaced or removed. electron-builder's own check starts its tools
; through %SYSTEMROOT%, which nsExec does not expand, so it never sees a running app. This one asks the user to quit
; from the tray and never closes anything itself; a silent run gives up with exit code 2.
!define RINNE_STILL_RUNNING_ZH "凛祢还开着：请在右下角托盘里右键凛祢的图标退出它，再点「重试」。"
!define RINNE_STILL_RUNNING_EN "Rinne is still running: right-click its icon in the system tray (bottom right), quit it, then click Retry."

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
    ; The Retry button is in the Windows display language, so the sentence follows it (primary language 4: Chinese).
    System::Call 'kernel32::GetUserDefaultUILanguage() i .R1'
    IntOp $R1 $R1 & 0x3FF
    ${If} $R1 == 4
      StrCpy $R2 "${RINNE_STILL_RUNNING_ZH}"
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
