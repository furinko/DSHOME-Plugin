param(
  [ValidateRange(0, 65535)][int]$DebugPort = 0,
  [string]$OutJson, [string]$ExePath = 'D:\DeepSeekharness\DeepSeek Harness.exe',
  [string]$TasksFile, [int]$ExpectedMainPid, [string]$ExpectedStart, [switch]$InspectOnly
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot 'lib\desktop-process.ps1')

$sessionId = [Diagnostics.Process]::GetCurrentProcess().SessionId
$result = [ordered]@{
  ok = $false; phase = 'identify'; reason = $null; sessionId = $sessionId; debugPort = $DebugPort
  prePids = @(); preMainPid = 0; oldAllExited = $false; newMainPid = 0; start = $null
  mainWindowHandle = 0; debugArgCount = 0; dshProcCount = 0
}

function Get-DshProcesses {
  $filter = "Name='DeepSeek Harness.exe' AND SessionId=$sessionId"
  $rows = @(Get-CimInstance Win32_Process -Filter $filter)
  # CIM can see an exiting child after its path and command line are gone.
  # Discard the whole snapshot once. Never ignore an unidentified process.
  if ($rows | Where-Object { -not $_.ExecutablePath -or -not $_.CommandLine }) {
    Start-Sleep -Milliseconds 200
    $rows = @(Get-CimInstance Win32_Process -Filter $filter)
  }
  Select-DshProcesses $rows $ExePath $sessionId
}

function Get-DshMain($Rows) {
  $root = Find-DshRoot $Rows
  if (-not $root) {
    if ($ExpectedMainPid -or $InspectOnly) { throw 'DESKTOP_CHANGED' }
    return
  }
  $proc = Get-Process -Id $root.ProcessId
  $null = $proc.Handle
  Assert-DshIdentity $root $proc $ExpectedMainPid $ExpectedStart
  return $proc
}

try {
  if ($sessionId -le 0) { throw 'UNKNOWN_SESSION' }
  $exe = Get-Item -LiteralPath $ExePath
  if ($exe.PSIsContainer -or $exe.Name -ne 'DeepSeek Harness.exe') { throw 'UNKNOWN_EXECUTABLE' }
  $ExePath = $exe.FullName
  if (-not $TasksFile) {
    $base = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $HOME '.dsh' }
    $TasksFile = Join-Path $base 'storages\dshome_tasks.json'
  }
  $rows = @(Get-DshProcesses)
  $result.prePids = @($rows | ForEach-Object { $_.ProcessId })
  $main = Get-DshMain $rows
  if ($main) { $result.preMainPid = $main.Id }
  if (-not $ExpectedMainPid -and @($rows | Where-Object { $_.CommandLine -match '--remote-debugging' }).Count) {
    throw 'UNOWNED_DEBUG_SESSION'
  }
  $result.phase = 'precheck'
  if ($main -and -not $InspectOnly) { Add-Type -Path (Join-Path $PSScriptRoot 'lib\DshRestart.cs') }
  Assert-DshIdle $TasksFile
  if (-not $InspectOnly) {
    if ($main) {
      $result.phase = 'close'
      if (-not $main.MainWindowHandle.ToInt64() -or $main.HasExited -or
          -not [DshRestart]::RequestExit($main.Id, $main.StartTime.ToFileTimeUtc(), $sessionId)) {
        throw 'CLOSE_REFUSED'
      }
      $deadline = [DateTime]::UtcNow.AddSeconds(18)
      while (@(Get-DshProcesses).Count) {
        if ([DateTime]::UtcNow -ge $deadline) { throw 'CLOSE_TIMEOUT' }
        Start-Sleep -Milliseconds 400
      }
    }
    $result.phase = 'launch'
    if (@(Get-DshProcesses).Count) { throw 'DESKTOP_CHANGED' }
    $result.oldAllExited = $true
    $launch = @{ FilePath = $ExePath; WorkingDirectory = $exe.DirectoryName; PassThru = $true }
    if ($DebugPort) {
      $launch.ArgumentList = @('--remote-debugging-address=127.0.0.1', "--remote-debugging-port=$DebugPort")
    }
    $main = Start-Process @launch
    $ExpectedMainPid = $main.Id
    $ExpectedStart = $main.StartTime.ToUniversalTime().Ticks.ToString()
  }
  $result.phase = 'verify'
  $result.newMainPid = $main.Id
  $result.start = $main.StartTime.ToUniversalTime().Ticks.ToString()
  $deadline = [DateTime]::UtcNow.AddSeconds(80)
  do {
    $rows = @(Get-DshProcesses)
    $main = Get-DshMain $rows
    $result.dshProcCount = $rows.Count
    $result.mainWindowHandle = $main.MainWindowHandle.ToInt64()
    $result.debugArgCount = @($rows | Where-Object { $_.CommandLine -match '--remote-debugging' }).Count
    if (-not $DebugPort -and $result.debugArgCount) { throw 'DEBUG_MODE_REMAINS' }
    if ($result.mainWindowHandle) {
      if (-not $DebugPort) { break }
      $listeners = @(Get-NetTCPConnection -State Listen | Where-Object { $_.LocalPort -eq $DebugPort })
      Assert-DshListeners $rows $listeners
      if ($listeners.Count -and $result.debugArgCount) { break }
    }
    if ($InspectOnly -or [DateTime]::UtcNow -ge $deadline) { throw 'DESKTOP_NOT_READY' }
    Start-Sleep -Milliseconds 500
  } while ($true)
  $result.phase = 'ready'
  $result.ok = $true
} catch {
  $reason = $_.Exception.Message
  $result.reason = if ($reason -cmatch '^[A-Z_]+$') { $reason } else { 'DESKTOP_CHECK_FAILED' }
}
if ($OutJson) { $result | ConvertTo-Json | Set-Content -LiteralPath $OutJson -Encoding UTF8 }
$result | ConvertTo-Json -Compress
if (-not $result.ok) { exit 1 }
