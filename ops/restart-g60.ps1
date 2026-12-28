param([switch]$Check)
# LueFeng game60 server supervisor manager (v2, 2026-12-28)
# -Check : NEVER kills a live server. Only verifies 5555 answers; starts supervisor if none exists.
# default: restart 5555 by killing its listener; the single supervisor loop relaunches it.
#          A new supervisor is started ONLY when none exists (prevents duplicate supervisors).
$ErrorActionPreference = 'Continue'
$serverDir = 'C:\wwwroot\game60\server'
$bat = "$serverDir\start-server.bat"
$log = 'C:\wwwroot\game60\ops-supervisor.log'

function Write-Log([string]$msg) {
  $line = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' ' + $msg
  Write-Host $line
  try { Add-Content -Path $log -Value $line -Encoding Ascii } catch {}
}

function Get-Port5555Pid {
  $lines = netstat -ano | Select-String ':5555' | Select-String 'LISTENING'
  foreach ($l in @($lines)) {
    if ($l.ToString() -match ':5555\s+\S+\s+LISTENING\s+(\d+)') { return [int]$Matches[1] }
  }
  return 0
}

function Get-SupervisorCount {
  try {
    $c = @(Get-CimInstance Win32_Process -Filter "Name='cmd.exe'" | Where-Object { $_.CommandLine -match 'start-server\.bat' })
    return $c.Count
  } catch { return -1 }
}

function Test-Http {
  try {
    $r = Invoke-WebRequest -Uri 'http://127.0.0.1:5555/version.json' -UseBasicParsing -TimeoutSec 5
    return ($r.StatusCode -eq 200)
  } catch { return $false }
}

function Start-Supervisor {
  Start-Process cmd -ArgumentList '/c', $bat -WindowStyle Hidden -WorkingDirectory $serverDir
}

if ($Check) {
  $p = Get-Port5555Pid
  $sup = Get-SupervisorCount
  if ($p -gt 0 -and (Test-Http)) {
    Write-Log ("[CHECK] OK pid=" + $p + " supervisors=" + $sup)
    exit 0
  }
  Write-Log ("[CHECK] unhealthy pid=" + $p + " supervisors=" + $sup)
  if ($sup -eq 0) {
    Write-Log "[CHECK] no supervisor -> starting start-server.bat"
    Start-Supervisor
  }
  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Seconds 1
    $np = Get-Port5555Pid
    if ($np -gt 0 -and (Test-Http)) {
      Write-Log ("[CHECK] recovered pid=" + $np + " supervisors=" + (Get-SupervisorCount))
      exit 0
    }
  }
  Write-Log "[CHECK] FAILED: 5555 not healthy after 20s"
  exit 1
}

# ---------- restart mode ----------
$old = Get-Port5555Pid
Write-Log ("[RESTART] requested old_pid=" + $old + " supervisors=" + (Get-SupervisorCount))
if ($old -gt 0) {
  & taskkill /f /t /pid $old 2>$null | Out-Null
}
for ($i = 0; $i -lt 15; $i++) {
  Start-Sleep -Seconds 1
  $np = Get-Port5555Pid
  if ($np -gt 0 -and $np -ne $old -and (Test-Http)) {
    Write-Log ("[RESTART] OK new_pid=" + $np + " supervisors=" + (Get-SupervisorCount))
    exit 0
  }
}
if ((Get-SupervisorCount) -eq 0) {
  Write-Log "[RESTART] no supervisor -> starting start-server.bat"
  Start-Supervisor
  for ($i = 0; $i -lt 25; $i++) {
    Start-Sleep -Seconds 1
    $np = Get-Port5555Pid
    if ($np -gt 0 -and (Test-Http)) {
      Write-Log ("[RESTART] OK (fresh supervisor) new_pid=" + $np + " supervisors=" + (Get-SupervisorCount))
      exit 0
    }
  }
  Write-Log "[RESTART] FAILED: 5555 not healthy after starting supervisor"
  exit 1
}
Write-Log ("[RESTART] FAILED: supervisor exists (" + (Get-SupervisorCount) + ") but 5555 not healthy in 15s")
exit 1