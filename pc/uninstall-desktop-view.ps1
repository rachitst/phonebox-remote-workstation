# Removes what install-desktop-view.ps1 added. Run in an elevated PowerShell (Run as administrator).
#   - stops and removes the "PhoneBox Desktop View bridge" sign-in task
#   - removes the "PhoneBox Desktop View" firewall rule
# TightVNC itself is left installed: remove it from Settings > Apps if you no longer want it.
$ErrorActionPreference = 'Continue'
$task = 'PhoneBox Desktop View bridge'
if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $task
    Unregister-ScheduledTask -TaskName $task -Confirm:$false
    Write-Host "Removed task '$task'"
}
# A desk server started by an older bridge (before 1.0.1) could outlive the task: end any still running from this folder
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Get-CimInstance Win32_Process -Filter "Name like 'python%'" |
    Where-Object { $_.CommandLine -and $_.CommandLine.Contains($here) -and $_.CommandLine -match 'desk_server\.py|bridge\.py' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; Write-Host "Ended leftover process $($_.ProcessId)" }
Get-NetFirewallRule -Group 'PhoneBox Desktop View' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
Write-Host 'Removed the PhoneBox Desktop View firewall rule'
Write-Host 'TightVNC is still installed; uninstall it from Settings > Apps if you want it gone.'
