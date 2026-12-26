param([int]$DebugPort = 0, [string]$OutJson, [string]$ExePath = 'D:\DeepSeekharness\DeepSeek Harness.exe')
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'

function Get-DshProcs {
  @(Get-CimInstance Win32_Process -Filter "Name='DeepSeek Harness.exe'" -ErrorAction SilentlyContinue | ForEach-Object {
    [pscustomobject]@{ ProcessId = [int]$_.ProcessId; ParentProcessId = [int]$_.ParentProcessId; CommandLine = $_.CommandLine }
  })
}

$pre = Get-DshProcs
$preDetail = @()
foreach ($p in $pre) {
  $proc = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue
  $preDetail += [pscustomobject]@{ pid = $p.ProcessId; ppid = $p.ParentProcessId; start = if ($proc) { $proc.StartTime.ToString('o') } else { $null }; cmd = $p.CommandLine }
}
$pidSet = @($pre | ForEach-Object { $_.ProcessId })
$mainCandidates = @($pre | Where-Object { $pidSet -notcontains $_.ParentProcessId })
$mainPid = if ($mainCandidates.Count -gt 0) { $mainCandidates[0].ProcessId } else { 0 }

$steps = @()
if ($mainPid -gt 0) {
  $mainProc = Get-Process -Id $mainPid -ErrorAction SilentlyContinue
  if ($mainProc) { $null = $mainProc.CloseMainWindow(); $steps += "CloseMainWindow pid $mainPid" }
}
$sw = [Diagnostics.Stopwatch]::StartNew()
while ($sw.ElapsedMilliseconds -lt 10000 -and (Get-DshProcs).Count -gt 0) { Start-Sleep -Milliseconds 400 }

$remaining = Get-DshProcs
if ($remaining.Count -gt 0) {
  $rootPids = @($remaining | Where-Object { $_.ProcessId -eq $mainPid -or $_.CommandLine -like '*dsh-desktop-host*' } | ForEach-Object { $_.ProcessId })
  if ($rootPids.Count -eq 0) { $rootPids = @($remaining[0].ProcessId) }
  foreach ($rp in $rootPids) { & taskkill /PID $rp /T 2>&1 | Out-Null }
  $steps += 'taskkill /T without /F on root pids'
  $sw2 = [Diagnostics.Stopwatch]::StartNew()
  while ($sw2.ElapsedMilliseconds -lt 8000 -and (Get-DshProcs).Count -gt 0) { Start-Sleep -Milliseconds 400 }
}
$remaining = Get-DshProcs
if ($remaining.Count -gt 0) {
  foreach ($p in $remaining) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
  $steps += ('fallback Stop-Process -Force on ' + $remaining.Count + ' procs')
  Start-Sleep -Seconds 3
}
$left = Get-DshProcs
$newPid = $null
if ($left.Count -eq 0) {
  $exe = $ExePath
  $workDir = Split-Path -Parent $ExePath
  if ($DebugPort -gt 0) {
    $newProc = Start-Process -FilePath $exe -WorkingDirectory $workDir -ArgumentList @('--remote-debugging-address=127.0.0.1', ("--remote-debugging-port=" + $DebugPort)) -PassThru
  } else {
    $newProc = Start-Process -FilePath $exe -WorkingDirectory $workDir -PassThru
  }
  $newPid = $newProc.Id
  $steps += ('relaunched pid ' + $newPid + ' debugPort=' + $DebugPort)
} else {
  $steps += ('ABORT relaunch: left procs=' + $left.Count)
}

$result = [ordered]@{
  prePids = @($preDetail | ForEach-Object { $_.pid })
  preMainPid = $mainPid
  steps = $steps
  oldAllExited = ($left.Count -eq 0)
  newMainPid = $newPid
  debugPort = $DebugPort
}
if ($OutJson) { $result | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $OutJson -Encoding UTF8 }
$result | ConvertTo-Json -Depth 5 -Compress
