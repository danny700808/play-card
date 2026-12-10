param([Parameter(Mandatory)][string]$Data)
$ErrorActionPreference = 'Stop'
$Data = (Resolve-Path -LiteralPath $Data).Path
$settings = Get-Content (Join-Path $Data 'counter-settings.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$env:FIRESTORE_EMULATOR_HOST = '127.0.0.1:18792'
$env:PYTHONPATH = $settings.dependencies
$env:PYTHONIOENCODING = 'utf-8'
$python = (Get-Command python.exe).Source
function Start-CounterProcess($exe, $arguments, $directory, $logName) {
    Start-Process -FilePath $exe -ArgumentList $arguments -WorkingDirectory $directory -WindowStyle Hidden -RedirectStandardOutput (Join-Path $Data "$logName.log") -RedirectStandardError (Join-Path $Data "$logName.err") | Out-Null
}
function Test-Port($port) {
    $client = [Net.Sockets.TcpClient]::new()
    try { $client.Connect('127.0.0.1',$port); return $true } catch { return $false } finally { $client.Dispose() }
}
if (!(Test-Port 18792)) {
    $argsList = @('-jar','firestore-1.19.8.jar','--host','127.0.0.1','--port','18792','--project_id','demo-youzi-pos-invoice','--rules','emulator.rules','--export-on-exit','db-export')
    $snapshot = Get-ChildItem -LiteralPath $Data -Filter '*.overall_export_metadata' -Recurse | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
    if ($snapshot) { $argsList += @('--seed_from_export',('"' + $snapshot.FullName + '"')) }
    Start-CounterProcess $settings.java $argsList $Data 'emulator'
    for ($i=0; $i -lt 40 -and !(Test-Port 18792); $i++) { Start-Sleep -Milliseconds 500 }
    if (!(Test-Port 18792)) { throw 'Firestore emulator did not start. Check emulator.err.' }
}
if (!(Test-Port 18791)) {
    Start-CounterProcess $python @('-u','counter.py','--data',('"' + $Data + '"')) $PSScriptRoot 'counter'
}
$worker = Get-CimInstance Win32_Process -Filter "Name='python.exe'" | Where-Object {
    $_.CommandLine -match 'worker\.py' -and $_.CommandLine -match [regex]::Escape($Data)
}
if (!$worker) {
    Start-CounterProcess $python @('-u','worker.py','--data',('"' + $Data + '"'),'--prefix',$settings.prefix,'--first',$settings.first,'--last',$settings.last,'--period',$settings.period) $PSScriptRoot 'worker'
}
