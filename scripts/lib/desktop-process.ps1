# Children appear and exit during startup. Retry an incomplete CIM snapshot
# as a whole, within the caller's deadline. Never omit an unidentified row.
function Read-DshProcesses([string]$ExePath, [int]$SessionId, [datetime]$Until, [scriptblock]$Query) {
  while ($true) {
    $rows = @(& $Query)
    try { return @(Select-DshProcesses $rows $ExePath $SessionId) }
    catch {
      if ($_.Exception.Message -notin @('UNKNOWN_EXECUTABLE', 'UNKNOWN_PROCESS') -or
          [DateTime]::UtcNow -ge $Until) { throw }
      Start-Sleep -Milliseconds 250
    }
  }
}

# These checks operate on a snapshot. They never signal a process.
function Select-DshProcesses($Rows, [string]$ExePath, [int]$SessionId) {
  $byId = @{}
  foreach ($row in $Rows) {
    if ($null -eq $row.SessionId) { throw 'UNKNOWN_SESSION' }
    if ($row.SessionId -ne $SessionId) { continue }
    if (-not $row.ExecutablePath) { throw 'UNKNOWN_EXECUTABLE' }
    if ([IO.Path]::GetFullPath($row.ExecutablePath) -ne $ExePath) { continue }
    if (-not $row.ProcessId -or $null -eq $row.ParentProcessId -or -not $row.CreationDate -or
        -not $row.CommandLine -or $byId.ContainsKey($row.ProcessId)) { throw 'UNKNOWN_PROCESS' }
    $byId[$row.ProcessId] = $row
  }

  # Only exclude a separate, verified headless CLI tree. A flag on a renderer
  # or an unknown second root must never grant permission to restart.
  $cli = [IO.Path]::Combine([IO.Path]::GetDirectoryName($ExePath), 'resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js')
  $exePattern = [regex]::Escape($ExePath.Replace('\', '/')).Replace('/', '[\\/]')
  $cliPattern = [regex]::Escape($cli.Replace('\', '/')).Replace('/', '[\\/]')
  $headless = '^"?' + $exePattern + '"?\s+--expose-internals\s+"?' + $cliPattern + '"?\s+--profile\s+headless(?:\s|$)'
  foreach ($row in $byId.Values) {
    $node = $row
    for ($depth = 0; $byId.ContainsKey($node.ParentProcessId); $depth++) {
      $parent = $byId[$node.ParentProcessId]
      if ($depth -ge $byId.Count -or $node.CreationDate -lt $parent.CreationDate) { throw 'INVALID_ANCESTRY' }
      $node = $parent
    }
    if ($node.CommandLine -notmatch $headless) { $row }
  }
}

function Find-DshRoot($Rows) {
  if (-not $Rows.Count) { return }
  $roots = @($Rows | Where-Object { $_.ParentProcessId -notin $Rows.ProcessId })
  if ($roots.Count -ne 1 -or $roots[0].CommandLine -match '(?:^|\s)"?--type(?:=|\s)|dsh-desktop-host') {
    throw 'AMBIGUOUS_TREE'
  }
  $roots[0]
}

function Assert-DshIdentity($Root, $Process, [int]$ExpectedMainPid, [string]$ExpectedStart) {
  if (-not $Root -or -not $Process -or $Process.HasExited -or $Process.Id -ne $Root.ProcessId -or
      $Process.Path -ne $Root.ExecutablePath -or $Process.SessionId -ne $Root.SessionId -or
      [Math]::Abs(($Process.StartTime.ToUniversalTime() - $Root.CreationDate.ToUniversalTime()).Ticks) -ge [TimeSpan]::TicksPerMillisecond -or
      ($ExpectedMainPid -and ($Process.Id -ne $ExpectedMainPid -or
        $Process.StartTime.ToUniversalTime().Ticks.ToString() -ne $ExpectedStart))) {
    throw 'DESKTOP_CHANGED'
  }
}

function Assert-DshListeners($Rows, $Listeners) {
  foreach ($listener in $Listeners) {
    if ($listener.LocalAddress -notin @('127.0.0.1', '::1') -or $listener.OwningProcess -notin $Rows.ProcessId) {
      throw 'UNOWNED_DEBUG_PORT'
    }
  }
}

function Test-DshBusy($Value) {
  if ($Value -is [array]) {
    foreach ($item in $Value) { if (Test-DshBusy $item) { return $true } }
  } elseif ($Value -is [pscustomobject]) {
    if ($Value.status -in @('queued', 'running', 'committing')) { return $true }
    foreach ($property in $Value.PSObject.Properties) { if (Test-DshBusy $property.Value) { return $true } }
  }
  return $false
}

function Assert-DshIdle([string]$TasksFile) {
  try { $raw = [IO.File]::ReadAllText($TasksFile) }
  catch [IO.FileNotFoundException] { return }
  catch { throw 'UNREADABLE_LEDGER' }
  try { $data = ConvertFrom-Json -InputObject $raw -ErrorAction Stop }
  catch { throw 'UNREADABLE_LEDGER' }
  $ledgers = $data.tables.ledgers
  if ($null -eq $ledgers) { $ledgers = $data.ledgers }
  if ($ledgers -isnot [pscustomobject] -and $ledgers -isnot [array]) { throw 'UNREADABLE_LEDGER' }
  if (Test-DshBusy $ledgers) { throw 'ACTIVE_TASKS' }
}
