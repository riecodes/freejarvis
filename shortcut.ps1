# The "Jarvis (old window)" Start Menu shortcut (per user). install.ps1 adds it, uninstall.ps1 removes it.
# "Jarvis" itself belongs to the Tauri app (C:\dev\jarvis, its NSIS installer makes that entry), so this one
# also deletes the old "Jarvis.lnk" when it still points at this folder's window.
#   shortcut.ps1 [-Port 8790]    make or refresh it (runs window\jarvis.vbs for this folder)
#   shortcut.ps1 -Remove         delete it, only if it belongs to this folder
# Keep this file ASCII: Windows PowerShell 5.1 runs it.
param([int]$Port = 0, [switch]$Remove)
$dir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$lnk = Join-Path $dir 'Jarvis (old window).lnk'
$vbs = Join-Path $PSScriptRoot 'window\jarvis.vbs'
$shell = New-Object -ComObject WScript.Shell
foreach ($old in @((Join-Path $dir 'Jarvis.lnk')) + $(if ($Remove) { $lnk })) {
  if ((Test-Path $old) -and $shell.CreateShortcut($old).Arguments -like "*$vbs*") { Remove-Item $old -Force }
}
if ($Remove) { return }
$s = $shell.CreateShortcut($lnk)
$s.TargetPath = Join-Path $env:SystemRoot 'System32\wscript.exe'
$s.Arguments = "//B //Nologo `"$vbs`"" + $(if ($Port) { " $Port" })
$s.WorkingDirectory = $PSScriptRoot
$s.IconLocation = Join-Path $PSScriptRoot 'window\jarvis.ico'
$s.Description = 'Open the old Jarvis window'
$s.Save()
