# Static inspection and synthetic inputs only. Never invoke the desktop driver.
$ErrorActionPreference = 'Stop'
$scripts = Join-Path $PSScriptRoot '..\..\scripts'
$guards = Join-Path $scripts 'lib\desktop-process.ps1'
$driver = Join-Path $scripts 'desktop-cycle.ps1'
foreach ($file in @($guards, $driver)) {
  $errors = $null
  $ast = [Management.Automation.Language.Parser]::ParseFile($file, [ref]$null, [ref]$errors)
  if ($errors) { throw ($errors | Out-String) }
  if ($ast.Extent.Text -match '(?i)\b(taskkill|Stop-Process|Kill)\b') { throw 'Forced process termination is forbidden' }
}
. $guards
$restart = Join-Path $scripts 'lib\DshRestart.cs'
Add-Type -Path $restart
$shutdown = @(Select-String -LiteralPath $restart -Pattern '\bRmShutdown\(')
if ($shutdown.Count -ne 2 -or $shutdown[1].Line -notmatch 'RmShutdown\(handle, 0, IntPtr.Zero\)') {
  throw 'Restart Manager must never force shutdown'
}

function Assert-Refused([string]$Reason, [scriptblock]$Action) {
  try { $null = & $Action } catch {
    if ($_.Exception.Message -eq $Reason) { return }
    throw
  }
  throw "Expected refusal $Reason"
}

$exe = 'D:\fixture\DeepSeek Harness.exe'
$at = [datetime]'2026-01-01T01:02:03'
function New-DshFixture($Id, $Parent, $Session = 7, $Path = $exe) {
  [pscustomobject]@{
    ProcessId = $Id; ParentProcessId = $Parent; CommandLine = 'fixture'
    ExecutablePath = $Path; SessionId = $Session; CreationDate = $at.AddSeconds($Id)
  }
}
$root = New-DshFixture 10 1
$child = New-DshFixture 11 10
$foreign = New-DshFixture 12 1 7 'D:\other\DeepSeek Harness.exe'
$otherSession = New-DshFixture 13 1 8
$rows = @(Select-DshProcesses @($root, $child, $foreign, $otherSession) $exe 7)
if ($rows.Count -ne 2 -or (Find-DshRoot $rows).ProcessId -ne 10) { throw 'Wrong desktop tree' }
# The CLI runs the same executable as the desktop, even in a separate profile.
$cli = New-DshFixture 20 2
$cli.CommandLine = '"D:\fixture\DeepSeek Harness.exe" --expose-internals D:\fixture\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js --profile headless --json'
$worker = New-DshFixture 21 20
$grandchild = New-DshFixture 22 21
$cliTree = @($grandchild, $worker, $cli)
$rows = @(Select-DshProcesses ($cliTree + @($root, $child)) $exe 7)
if ($rows.Count -ne 2 -or (Find-DshRoot $rows).ProcessId -ne 10) { throw 'Headless work confused with desktop' }
if (@(Select-DshProcesses $cliTree $exe 7).Count) { throw 'Headless work blocks desktop restart' }
foreach ($unknown in @($cli.CommandLine.Replace('headless', 'desktop'), $cli.CommandLine.Replace('headless', 'headless-test'),
                      $cli.CommandLine.Replace('fixture\resources', 'elsewhere\resources'), ('other ' + $cli.CommandLine))) {
  $other = New-DshFixture 23 3
  $other.CommandLine = $unknown
  Assert-Refused AMBIGUOUS_TREE { Find-DshRoot @(Select-DshProcesses @($root, $other) $exe 7) }
}
$slashCli = New-DshFixture 20 2
$slashCli.CommandLine = '"D:/fixture/DeepSeek Harness.exe" --expose-internals D:/fixture/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js --profile headless --json'
$slashWorker = New-DshFixture 21 20
$slashGrandchild = New-DshFixture 22 21
$slashTree = @($slashGrandchild, $slashWorker, $slashCli)
$slashRows = @(Select-DshProcesses ($slashTree + @($root, $child)) $exe 7)
if ($slashRows.Count -ne 2 -or (Find-DshRoot $slashRows).ProcessId -ne 10) { throw 'Forward-slash headless work confused with desktop' }
if (@(Select-DshProcesses $slashTree $exe 7).Count) { throw 'Forward-slash headless work blocks desktop restart' }

$cliForward = 'D:/fixture/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'
$cliBackslash = 'D:\fixture\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js'
foreach ($commandLine in @(('"D:\fixture\DeepSeek Harness.exe" --expose-internals "' + $cliForward + '" --profile headless --json'),
                          ('"D:/fixture/DeepSeek Harness.exe" --expose-internals "' + $cliBackslash + '" --profile headless --json'))) {
  $mixedCli = New-DshFixture 20 2
  $mixedCli.CommandLine = $commandLine
  $mixedWorker = New-DshFixture 21 20
  $mixedGrandchild = New-DshFixture 22 21
  $mixedTree = @($mixedGrandchild, $mixedWorker, $mixedCli)
  $mixedRows = @(Select-DshProcesses ($mixedTree + @($root, $child)) $exe 7)
  if ($mixedRows.Count -ne 2 -or (Find-DshRoot $mixedRows).ProcessId -ne 10) { throw 'Mixed-separator headless work confused with desktop' }
  if (@(Select-DshProcesses $mixedTree $exe 7).Count) { throw 'Mixed-separator headless work blocks desktop restart' }
}

foreach ($unknown in @($slashCli.CommandLine.Replace('--profile headless', '--profile web'),
                      $slashCli.CommandLine.Replace('--profile headless', '--profile headless-test'),
                      $slashCli.CommandLine.Replace('D:/fixture/resources', 'D:/elsewhere/resources'),
                      $slashCli.CommandLine.Replace('/cli.js', '/other-cli.js'),
                      $slashCli.CommandLine.Replace('cli.js', 'cli.js.bak'),
                      $slashCli.CommandLine.Replace('"D:/fixture/DeepSeek Harness.exe"', '"D:/other/DeepSeek Harness.exe"'),
                      ('other ' + $slashCli.CommandLine))) {
  $other = New-DshFixture 23 3
  $other.CommandLine = $unknown
  Assert-Refused AMBIGUOUS_TREE { Find-DshRoot @(Select-DshProcesses @($root, $other) $exe 7) }
}
$incomplete = New-DshFixture 14 1 7 $null
Assert-Refused UNKNOWN_EXECUTABLE { Read-DshProcesses $exe 7 ([DateTime]::MinValue) { $root; $incomplete } }
$snapshots = [Collections.Queue]::new()
$snapshots.Enqueue(@($root, $incomplete))
$snapshots.Enqueue(@($incomplete))
$snapshots.Enqueue(@($root, $child))
$stable = @(Read-DshProcesses $exe 7 ([DateTime]::UtcNow.AddSeconds(5)) { $snapshots.Dequeue() })
if ($snapshots.Count -or $stable.Count -ne 2 -or (Find-DshRoot $stable).ProcessId -ne 10) {
  throw 'Incomplete snapshots must be discarded in full'
}
Assert-Refused AMBIGUOUS_TREE { Find-DshRoot @($root, (New-DshFixture 14 1)) }
Assert-Refused INVALID_ANCESTRY { Select-DshProcesses @($root, (New-DshFixture 8 10)) $exe 7 }
Assert-Refused INVALID_ANCESTRY { Select-DshProcesses @($root, (New-DshFixture 14 15), (New-DshFixture 15 14)) $exe 7 }
$child.CommandLine = 'fixture --type=renderer'
Assert-Refused AMBIGUOUS_TREE { Find-DshRoot @($child) }

$proc = [pscustomobject]@{ Id = 10; StartTime = $root.CreationDate; Path = $exe; SessionId = 7; HasExited = $false }
$start = $proc.StartTime.ToUniversalTime().Ticks.ToString()
Assert-DshIdentity $root $proc 10 $start
Assert-Refused DESKTOP_CHANGED { Assert-DshIdentity $root $proc 11 $start }
Assert-Refused DESKTOP_CHANGED { Assert-DshIdentity $root $proc 10 '1' }
$proc.StartTime = $proc.StartTime.AddSeconds(1)
Assert-Refused DESKTOP_CHANGED { Assert-DshIdentity $root $proc 0 '' }
$listener = [pscustomobject]@{ OwningProcess = 11; LocalAddress = '127.0.0.1' }
Assert-DshListeners $rows @($listener)
$listener.OwningProcess = 12
Assert-Refused UNOWNED_DEBUG_PORT { Assert-DshListeners $rows @($listener) }
$listener.OwningProcess = 11
$listener.LocalAddress = '0.0.0.0'
Assert-Refused UNOWNED_DEBUG_PORT { Assert-DshListeners $rows @($listener) }

$file = [IO.Path]::GetTempFileName()
try {
  foreach ($status in @('queued', 'running', 'committing')) {
    [IO.File]::WriteAllText($file, '{"tables":{"ledgers":{"board":{"tasks":[{"runs":[{"status":"' + $status + '"}]}]}}}}')
    Assert-Refused ACTIVE_TASKS { Assert-DshIdle $file }
  }
  foreach ($invalid in @('{', '{}', '{"ledgers":1}')) {
    [IO.File]::WriteAllText($file, $invalid)
    Assert-Refused UNREADABLE_LEDGER { Assert-DshIdle $file }
  }
  foreach ($idle in @('{"ledgers":[]}', '{"tables":{"ledgers":{"board":{"tasks":[{"status":"completed"}]}}}}')) {
    [IO.File]::WriteAllText($file, $idle)
    Assert-DshIdle $file
  }
} finally { Remove-Item -LiteralPath $file -Force }
