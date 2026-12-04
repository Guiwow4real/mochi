# Refined shell measurement: paint (not window creation), and per-process RSS breakdown.
$ErrorActionPreference = 'SilentlyContinue'
$exe = (Join-Path $PSScriptRoot '..\src-tauri\target\release\mochi.exe')

Get-Process mochi | Stop-Process -Force
Get-Process msedgewebview2 | Where-Object { $_.StartTime -gt (Get-Date).AddMinutes(-10) } | Stop-Process -Force
Start-Sleep -Milliseconds 600

$before = @(Get-Process msedgewebview2 | Select-Object -ExpandProperty Id)
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$proc = Start-Process -FilePath $exe -PassThru

$title = ''
$paintMs = 0
while ($sw.Elapsed.TotalSeconds -lt 40) {
    Start-Sleep -Milliseconds 25
    $p = Get-Process -Id $proc.Id
    if ($p -and $p.MainWindowTitle -like 'ready*') {
        $title = $p.MainWindowTitle
        $paintMs = [math]::Round($sw.Elapsed.TotalMilliseconds)
        break
    }
}

Start-Sleep -Milliseconds 1200
$app = Get-Process -Id $proc.Id
$wv = @(Get-Process msedgewebview2 | Where-Object { $before -notcontains $_.Id })
$perProc = @($wv | ForEach-Object {
    $cmd = ''
    try { $cmd = (Get-CimInstance Win32_Process -Filter "ProcessId=$($_.Id)" -ErrorAction Stop).CommandLine } catch { $cmd = '' }
    $type = 'unknown'
    if ($cmd -match '--type=([a-z-]+)') { $type = $Matches[1] }
    elseif ($cmd -match 'crashpad') { $type = 'crashpad' }
    [pscustomobject]@{ type = $type; rssMB = [math]::Round($_.WorkingSet64 / 1MB, 1) }
})
$wvSum = [math]::Round((($wv | Measure-Object WorkingSet64 -Sum).Sum) / 1MB, 1)
$appRss = [math]::Round($app.WorkingSet64 / 1MB, 1)
$privateSum = [math]::Round((($wv | Measure-Object PrivateMemorySize64 -Sum).Sum + $app.PrivateMemorySize64) / 1MB, 1)

[pscustomobject]@{
    exeMB        = [math]::Round((Get-Item $exe).Length / 1MB, 2)
    windowTitleSeen = $title
    paintMs      = $paintMs
    inPageMs     = ($title -replace '[^0-9]', '')
    appRssMB     = $appRss
    webviewRssMB = $wvSum
    totalRssMB   = [math]::Round($appRss + $wvSum, 1)
    privateMB    = $privateSum
    webviewProcs = $wv.Count
    breakdown    = $perProc
} | ConvertTo-Json -Depth 4

Stop-Process -Id $proc.Id -Force
Start-Sleep -Milliseconds 300
$wv | ForEach-Object { Stop-Process -Id $_.Id -Force }
