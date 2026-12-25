; Fleet per-user NSIS installer (x64).
; Non-collision invariants:
; - Installs to $LOCALAPPDATA\Programs\Fleet Desktop (avoids JetBrains Fleet's Programs\Fleet and Electron's Programs\Fleet Console).
; - Uses HKCU\Software\com.dotobokuri.fleet-desktop and Uninstall\com.dotobokuri.fleet-desktop.
; - Places a single Start Menu shortcut ($SMPROGRAMS\Fleet.lnk) with no subfolder.
; - Never touches HKCU\Software\Classes\fleet or Chrome NativeMessagingHosts.
; - Supports interactive directory selection and silent updates (/S --force-run).

Unicode True
SetCompressor /SOLID lzma

!include "MUI2.nsh"
!include "FileFunc.nsh"

!ifndef APP_VERSION
  !error "APP_VERSION must be defined via /DAPP_VERSION=..."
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

!define APP_NAME "Fleet"
!define APP_EXE "Fleet.exe"
!define APP_ID "com.dotobokuri.fleet-desktop"
!define INSTALL_DIR_NAME "Fleet Desktop"
!define PUBLISHER "Fleet Console"
!define REG_APP_KEY "Software\${APP_ID}"
!define REG_UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}"

Name "${APP_NAME} ${APP_VERSION}"
OutFile "${OUT_FILE}"
InstallDir "$LOCALAPPDATA\Programs\${INSTALL_DIR_NAME}"
InstallDirRegKey HKCU "${REG_APP_KEY}" "InstallDir"
RequestExecutionLevel user
ShowInstDetails show
ShowUnInstDetails show

!define MUI_ABORTWARNING
!define MUI_ICON "${ICON_FILE}"
!define MUI_UNICON "${ICON_FILE}"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "$(LAUNCH_APP_TEXT)"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "Korean"

LangString LAUNCH_APP_TEXT ${LANG_ENGLISH} "Launch ${APP_NAME}"
LangString LAUNCH_APP_TEXT ${LANG_KOREAN} "${APP_NAME} 실행"
LangString EXE_WRITE_FAILED ${LANG_ENGLISH} "Failed to write ${APP_EXE}. Close ${APP_NAME} and try again."
LangString EXE_WRITE_FAILED ${LANG_KOREAN} "${APP_EXE} 파일을 쓸 수 없습니다. ${APP_NAME} 앱을 종료한 뒤 다시 시도해 주세요."

Function .onInit
  ; If upgrading an existing Fleet install, preserve its install directory.
  ReadRegStr $0 HKCU "${REG_APP_KEY}" "InstallDir"
  StrCmp $0 "" +2
    StrCpy $INSTDIR $0
FunctionEnd

Section "Install"
  SetShellVarContext current
  SetOutPath "$INSTDIR"

  ; Wait briefly if an existing Fleet.exe is finishing shutdown during silent self-update.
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
    Abort "$(EXE_WRITE_FAILED)"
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

  ; Single Start Menu shortcut with no subfolder + Desktop shortcut.
  CreateShortcut "$SMPROGRAMS\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
  CreateShortcut "$DESKTOP\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0

  ; Registry entries strictly scoped to com.dotobokuri.fleet-desktop.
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
  Delete "$SMPROGRAMS\${APP_NAME}.lnk"

  Delete "$INSTDIR\${APP_EXE}"
  Delete "$INSTDIR\Uninstall ${APP_NAME}.exe"
  RMDir /r "$INSTDIR\resources"
  RMDir /r "$INSTDIR\helpers"
  RMDir "$INSTDIR"

  DeleteRegKey HKCU "${REG_UNINSTALL_KEY}"
  DeleteRegKey HKCU "${REG_APP_KEY}"
SectionEnd
