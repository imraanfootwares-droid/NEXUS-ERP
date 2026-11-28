; Nexus ERP — Friendly Windows 10/11 (64-bit) Compatibility Guard
; Runs before installation starts so Windows 7, 8, 8.1, or 32-bit PCs receive
; a clear explanation instead of an unreadable DLL crash after installing.

!macro preInit
  !ifndef BUILD_UNINSTALLER
    ${IfNot} ${AtLeastWin10}
      MessageBox MB_OK|MB_ICONEXCLAMATION "Nexus ERP Desktop requires Windows 10 or Windows 11 (64-bit).$\r$\n$\r$\nWindows 7, Windows 8, and Windows 8.1 are no longer supported by the built-in browser and database engines.$\r$\n$\r$\nTo use Nexus ERP on this PC:$\r$\n- Upgrade Windows to Windows 10 or Windows 11 (64-bit), OR$\r$\n- Open Nexus ERP in Firefox ESR / Supermium using Nexus ERP Cloud or your shop's LAN/Wi-Fi billing PC." /SD IDOK
      SetErrorLevel 1
      Quit
    ${EndIf}

    ${IfNot} ${RunningX64}
      MessageBox MB_OK|MB_ICONEXCLAMATION "Nexus ERP Desktop requires a 64-bit (x64) edition of Windows 10 or Windows 11.$\r$\n$\r$\nThis PC is running 32-bit Windows. Please install on a 64-bit Windows 10/11 PC, or open Nexus ERP from a web browser over Cloud / shop LAN." /SD IDOK
      SetErrorLevel 1
      Quit
    ${EndIf}
  !endif
!macroend

; Versions up to 1.4.0 cached pages inside the program folder, with paths too long for
; the uninstaller, so upgrades failed. Remove that cache (long-path safe) before upgrading.
!macro customInit
  ${If} ${FileExists} "$INSTDIR\resources\standalone\.next\server\route-cache\*.*"
    nsExec::Exec `"$SYSDIR\cmd.exe" /c rmdir /s /q "\\?\$INSTDIR\resources\standalone\.next\server\route-cache"`
    Pop $0
  ${EndIf}
!macroend
