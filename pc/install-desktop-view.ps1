# PhoneBox Desktop View: one-time setup. Run in an elevated PowerShell (Run as administrator).
#
#   1. Installs TightVNC Server from the MSI you downloaded (signature checked): server only, as a service, NO firewall
#      exception, loopback-only (127.0.0.1:5900), HTTP viewer off, file transfers off, VNC password required.
#      No password is set here: TightVNC refuses every connection until you set one in its settings.
#   2. Firewall: allows TCP 6080 to pythonw.exe ONLY on the Tailscale adapter, ONLY from 100.64.0.0/10.
#   3. Registers the sign-in task "PhoneBox Desktop View bridge" (runs as you, not elevated) and starts it.
#
# It does not touch Windows Remote Desktop, other firewall rules, or anything else.
param(
    [Parameter(Mandatory = $true)][string]$Msi,                       # path to tightvnc-2.8.91-gpl-setup-64bit.msi
    [string]$ExpectedSha256 = '1E62D0C6A61EA0CBE8427C1ED4A926E84C53B0DA85BF97056BD2261A88AC8BF8', # 2.8.91 64-bit; '' to skip
    [string]$Python = '',                                             # pythonw.exe; found on PATH when empty
    [string]$User = "$env:USERDOMAIN\$env:USERNAME"                   # the Windows account that signs in
)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$log = Join-Path $root 'logs\install.log'
New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null
function Log($m) { "$(Get-Date -Format s) $m" | Tee-Object -FilePath $log -Append | Write-Host }

try {
    Log '=== install-desktop-view start ==='
    if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
            [Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run this in an elevated PowerShell (Run as administrator).' }
    if (-not $Python) { $Python = (Get-Command pythonw.exe -ErrorAction SilentlyContinue).Source }
    if (-not $Python -or -not (Test-Path $Python)) { throw 'pythonw.exe not found: install Python 3 (python.org) or pass -Python C:\path\to\pythonw.exe' }
    if (-not (Get-NetAdapter -Name 'Tailscale*' -ErrorAction SilentlyContinue)) { throw 'No Tailscale network adapter: install Tailscale and sign in first.' }

    # ---- 1. TightVNC ----
    $Msi = (Resolve-Path $Msi).Path
    $sig = Get-AuthenticodeSignature $Msi
    if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'GlavSoft') { throw "MSI signature not valid: $($sig.Status) $($sig.SignerCertificate.Subject)" }
    if ($ExpectedSha256 -and (Get-FileHash $Msi).Hash -ne $ExpectedSha256) { throw 'MSI hash differs from TightVNC 2.8.91 64-bit (pass -ExpectedSha256 "" to accept another signed version)' }
    $props = @(
        'ADDLOCAL=Server', 'SERVER_REGISTER_AS_SERVICE=1', 'SERVER_ADD_FIREWALL_EXCEPTION=0',
        'ADD_FIREWALL_EXCEPTION=0', 'VIEWER_ADD_FIREWALL_EXCEPTION=0',
        'SET_LOOPBACKONLY=1', 'VALUE_OF_LOOPBACKONLY=1', 'SET_ALLOWLOOPBACK=1', 'VALUE_OF_ALLOWLOOPBACK=1',
        'SET_ACCEPTHTTPCONNECTIONS=1', 'VALUE_OF_ACCEPTHTTPCONNECTIONS=0',
        'SET_ENABLEFILETRANSFERS=1', 'VALUE_OF_ENABLEFILETRANSFERS=0',
        'SET_USEVNCAUTHENTICATION=1', 'VALUE_OF_USEVNCAUTHENTICATION=1',
        'SET_REMOVEWALLPAPER=1', 'VALUE_OF_REMOVEWALLPAPER=1')
    $msiLog = Join-Path $root 'logs\tightvnc-msi.log'
    $p = Start-Process msiexec.exe -ArgumentList (@('/i', "`"$Msi`"", '/qn', '/norestart', '/l*v', "`"$msiLog`"") + $props) -Wait -PassThru
    Log "TightVNC msiexec exit code: $($p.ExitCode)"
    if ($p.ExitCode -notin 0, 3010) { throw "TightVNC install failed ($($p.ExitCode)); see $msiLog" }
    $k = Get-ItemProperty 'HKLM:\SOFTWARE\TightVNC\Server'
    if ($k.LoopbackOnly -ne 1) { throw 'TightVNC LoopbackOnly is not 1' }
    # no TightVNC firewall rule may exist: VNC must never be reachable from the network directly
    Get-NetFirewallRule -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match 'TightVNC|tvnserver' } |
        ForEach-Object { Log "Removing firewall rule $($_.DisplayName)"; Remove-NetFirewallRule -Name $_.Name }
    Log "TightVNC: loopback only, file transfers off, VNC password required; service $((Get-Service tvnserver).Status)"

    # ---- 2. Firewall for the bridge ----
    $grp = 'PhoneBox Desktop View'
    Get-NetFirewallRule -Group $grp -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    New-NetFirewallRule -DisplayName 'PhoneBox Desktop View via Tailscale only (TCP 6080)' -Group $grp `
        -Direction Inbound -Action Allow -Protocol TCP -LocalPort 6080 -Program $Python `
        -InterfaceAlias 'Tailscale' -RemoteAddress '100.64.0.0/10' -Profile Any | Out-Null
    Log "Firewall: TCP 6080 for $Python on the Tailscale adapter from 100.64.0.0/10 only"

    # ---- 3. Sign-in task for the bridge ----
    $task = 'PhoneBox Desktop View bridge'
    $action = New-ScheduledTaskAction -Execute $Python -Argument "`"$root\bridge.py`"" -WorkingDirectory $root
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $User
    $principal = New-ScheduledTaskPrincipal -UserId $User -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) `
        -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew -StartWhenAvailable
    Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
    Start-ScheduledTask -TaskName $task
    Log "Scheduled task '$task' registered for $User and started"
    Log '=== DONE: now set a VNC password in TightVNC Service Configuration (Server tab > Primary password) ==='
} catch {
    Log "ERROR: $($_.Exception.Message)"
    exit 1
}
