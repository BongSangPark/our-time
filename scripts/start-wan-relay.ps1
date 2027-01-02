param(
    [Parameter(Mandatory = $true)]
    [uri]$RelayUrl
)

$ErrorActionPreference = 'Stop'
$videoRoot = Join-Path $env:LOCALAPPDATA 'OurTimeVideo'
$worker = Join-Path (Split-Path -Parent $PSScriptRoot) 'wan-relay-worker.mjs'
$tokenPath = Join-Path $videoRoot 'relay-token.dpapi'
$comfy = Join-Path $videoRoot 'ComfyUI'
$basePython = Join-Path $env:LOCALAPPDATA 'Programs\Python\Python311\python.exe'
$python = Join-Path $videoRoot 'venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python -PathType Leaf)) {
    $python = $basePython
}
$node = (Get-Command node.exe).Source

$token = Get-Content -LiteralPath $tokenPath | ConvertTo-SecureString
$env:WAN_RELAY_URL = $RelayUrl.AbsoluteUri
$env:WAN_LOCAL_URL = 'http://127.0.0.1:8197'
$env:WAN_LOCAL_DIR = $comfy
$env:WAN_LOCAL_OUTPUT_DIR = Join-Path $videoRoot 'rendered'

function Start-ComfyIfNeeded {
    $listener = Get-NetTCPConnection -State Listen -LocalAddress 127.0.0.1 -LocalPort 8197 -ErrorAction SilentlyContinue
    if ($listener) { return }
    $booting = Get-CimInstance Win32_Process -Filter "Name = 'python.exe'" |
        Where-Object { $_.ExecutablePath -in @($python, $basePython) -and $_.CommandLine -match 'main\.py.*--listen\s+127\.0\.0\.1\s+--port\s+8197(?:\s|$)' }
    if ($booting) { return }
    $inputDir = Join-Path $videoRoot 'input'
    $comfyArgs = "main.py --listen 127.0.0.1 --port 8197 --input-directory `"$inputDir`" --output-directory `"$env:WAN_LOCAL_OUTPUT_DIR`" --disable-auto-launch --lowvram"
    Start-Process -FilePath $python -WorkingDirectory $comfy -ArgumentList $comfyArgs -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $videoRoot 'relay-comfy.log') `
        -RedirectStandardError (Join-Path $videoRoot 'relay-comfy-errors.log')
}

Start-ComfyIfNeeded
$env:WAN_RELAY_TOKEN = [Net.NetworkCredential]::new('', $token).Password
$process = Start-Process -FilePath $node -ArgumentList ('"' + $worker + '"') -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput (Join-Path $videoRoot 'wan-relay.log') `
    -RedirectStandardError (Join-Path $videoRoot 'wan-relay-errors.log')
Remove-Item Env:WAN_RELAY_TOKEN
while (-not $process.WaitForExit(15000)) {
    Start-ComfyIfNeeded
}
exit $process.ExitCode
