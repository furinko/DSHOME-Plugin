param()
$all = @(Get-CimInstance Win32_Process -Filter "Name = 'DeepSeek Harness.exe'")
$dbg = @($all | Where-Object { $_.CommandLine -match 'remote-debugging' })
$winProc = $null
foreach ($p in $all) {
  $gp = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue
  if ($gp -and $gp.MainWindowHandle.ToInt64() -ne 0) { $winProc = $gp; break }
}
$out = [ordered]@{
  dshProcCount = $all.Count
  debugArgCount = $dbg.Count
  mainWindowHandle = if ($winProc) { $winProc.MainWindowHandle.ToInt64() } else { 0 }
  mainWindowTitle = if ($winProc) { $winProc.MainWindowTitle } else { '' }
  mainWindowPid = if ($winProc) { $winProc.Id } else { 0 }
}
Write-Output ($out | ConvertTo-Json -Compress)
