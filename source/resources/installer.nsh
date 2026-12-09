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
