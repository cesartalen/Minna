; `minna` in a terminal: the small program lies as minna.com beside minna.exe, and the folder is in the person's own PATH.
; PATH is changed by that program and not here, since texts are cut at 1,024 letters here. See src/path.rs.

!macro NSIS_HOOK_POSTINSTALL
  Delete "$INSTDIR\minna.com"
  Rename "$INSTDIR\minna-command.exe" "$INSTDIR\minna.com"
  nsExec::Exec '"$INSTDIR\minna.com" --path-add'
  Pop $0
  SendMessage 0xFFFF 0x001A 0 "STR:Environment" /TIMEOUT=2000 ; terminals that are opened from now on know it
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; A new version comes in place of this one: then all stays.
  ${If} $UpdateMode <> 1
    nsExec::Exec '"$INSTDIR\minna.com" --path-remove'
    Pop $0
    SendMessage 0xFFFF 0x001A 0 "STR:Environment" /TIMEOUT=2000
    Delete "$INSTDIR\minna.com"
  ${EndIf}
!macroend
