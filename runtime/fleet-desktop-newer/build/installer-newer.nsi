; Fleet Console Newer per-user NSIS installer (x64).
; Non-collision invariants:
; - Installs to $LOCALAPPDATA\Programs\Fleet Console Newer (separate from Fleet Console).
; - Uses HKCU\Software\Fleet Console Newer and Uninstall\com.dotobokuri.fleet-console-newer.
; - Never touches HKCU\Software\Classes\fleet or Chrome NativeMessagingHosts.
; - Supports interactive directory selection and silent updates (/S --force-run).

Unicode True
SetCompressor /SOLID lzma

!include "MUI2.nsh"
!include "FileFunc.nsh"

!ifndef APP_VERSION
  !define APP_VERSION "0.93.3"
!endif
!ifndef STAGE_DIR
  !error "STAGE_DIR must be defined via /DSTAGE_DIR=..."
!endif
!ifndef OUT_FILE
  !error "OUT_FILE must be defined via /DOUT_FILE=..."
!endif
!ifndef ICON_FILE
  !error "ICON_FILE must be defined via /DICON_FILE=..."
!endif

!define APP_NAME "Fleet Console Newer"
!define APP_EXE "Fleet Console Newer.exe"
!define APP_ID "com.dotobokuri.fleet-console-newer"
!define PUBLISHER "Fleet Console"
!define REG_APP_KEY "Software\${APP_NAME}"
!define REG_UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}"

Name "${APP_NAME} ${APP_VERSION}"
OutFile "${OUT_FILE}"
InstallDir "$LOCALAPPDATA\Programs\${APP_NAME}"
InstallDirRegKey HKCU "${REG_APP_KEY}" "InstallDir"
RequestExecutionLevel user
ShowInstDetails show
ShowUnInstDetails show

!define MUI_ABORTWARNING
!define MUI_ICON "${ICON_FILE}"
!define MUI_UNICON "${ICON_FILE}"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "Launch ${APP_NAME}"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "Korean"

Function .onInit
  ; If upgrading an existing Fleet Console Newer install, preserve its install directory.
  ReadRegStr $0 HKCU "${REG_APP_KEY}" "InstallDir"
  StrCmp $0 "" +2
    StrCpy $INSTDIR $0
FunctionEnd

Section "Install"
  SetShellVarContext current
  SetOutPath "$INSTDIR"

  ; Wait briefly if an existing Fleet Console Newer.exe is finishing shutdown during silent self-update.
  StrCpy $R0 0
  retry_exe:
    ClearErrors
    File "/oname=${APP_EXE}" "${STAGE_DIR}\${APP_EXE}"
    IfErrors 0 exe_done
    IntOp $R0 $R0 + 1
    IntCmp $R0 40 exe_fail
    Sleep 250
    Goto retry_exe
  exe_fail:
    Abort "Failed to write ${APP_EXE}. Close ${APP_NAME} and try again."
  exe_done:

  ; Replace resources and helpers cleanly so stale assets from older versions are removed.
  RMDir /r "$INSTDIR\resources"
  RMDir /r "$INSTDIR\helpers"

  SetOutPath "$INSTDIR\resources"
  File /r "${STAGE_DIR}\resources\*.*"

  !ifdef HAS_HELPERS
    SetOutPath "$INSTDIR\helpers"
    File /r "${STAGE_DIR}\helpers\*.*"
  !endif

  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall ${APP_NAME}.exe"

  ; Shortcuts (separate name from shipped Fleet Console).
  CreateDirectory "$SMPROGRAMS\${APP_NAME}"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
  CreateShortcut "$DESKTOP\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0

  ; Registry entries strictly scoped to Fleet Console Newer / com.dotobokuri.fleet-console-newer.
  WriteRegStr HKCU "${REG_APP_KEY}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${REG_APP_KEY}" "Version" "${APP_VERSION}"

  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0

  WriteRegStr HKCU "${REG_UNINSTALL_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "${REG_UNINSTALL_KEY}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "${REG_UNINSTALL_KEY}" "Publisher" "${PUBLISHER}"
  WriteRegStr HKCU "${REG_UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${REG_UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\${APP_EXE},0"
  WriteRegStr HKCU "${REG_UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\Uninstall ${APP_NAME}.exe"'
  WriteRegStr HKCU "${REG_UNINSTALL_KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall ${APP_NAME}.exe" /S'
  WriteRegDWORD HKCU "${REG_UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${REG_UNINSTALL_KEY}" "NoRepair" 1
  WriteRegDWORD HKCU "${REG_UNINSTALL_KEY}" "EstimatedSize" "$0"

  ; Silent self-update relaunch support (`staging-*.exe /S --force-run`).
  IfSilent 0 skip_force_run
    ${GetParameters} $R1
    ClearErrors
    ${GetOptions} $R1 "--force-run" $R2
    IfErrors skip_force_run 0
      Exec '"$INSTDIR\${APP_EXE}"'
  skip_force_run:
SectionEnd

Section "Uninstall"
  SetShellVarContext current

  Delete "$DESKTOP\${APP_NAME}.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk"
  RMDir "$SMPROGRAMS\${APP_NAME}"

  Delete "$INSTDIR\${APP_EXE}"
  Delete "$INSTDIR\Uninstall ${APP_NAME}.exe"
  RMDir /r "$INSTDIR\resources"
  RMDir /r "$INSTDIR\helpers"
  RMDir "$INSTDIR"

  DeleteRegKey HKCU "${REG_UNINSTALL_KEY}"
  DeleteRegKey HKCU "${REG_APP_KEY}"
SectionEnd
