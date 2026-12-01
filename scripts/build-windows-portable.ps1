$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$repo = Split-Path $PSScriptRoot -Parent
$node = node.exe -p 'process.execPath'
if ($LASTEXITCODE -ne 0) { throw 'Could not locate Node.js' }
$platform = & $node -p 'process.platform + process.arch'
if ($LASTEXITCODE -ne 0 -or $platform -ne 'win32x64') {
    throw 'This build requires Windows x64 Node.js'
}

$tempRoot = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { [IO.Path]::GetTempPath() }
$work = Join-Path $tempRoot ('chatgpt-portable-' + [guid]::NewGuid().ToString('N'))
$stage = Join-Path $work 'package'
$output = Join-Path $repo 'dist'
$zip = Join-Path $output 'ChatGPT-Archive-Windows-x64-Portable.zip'
$server = $null
$originalPort = $env:PORT
$originalDataDir = $env:CHATGPT_EXPORT_DATA_DIR

try {
    New-Item -ItemType Directory -Path $stage, $output -Force | Out-Null
    foreach ($item in @('app', 'server', 'node_modules', 'package.json', 'LICENSE', 'NOTICE.md')) {
        Copy-Item -LiteralPath (Join-Path $repo $item) -Destination $stage -Recurse
    }
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Start-ChatGPT-Archive.cmd') -Destination $stage
    Copy-Item -LiteralPath $node -Destination (Join-Path $stage 'node.exe')

    $nodeLicense = Join-Path (Split-Path $node -Parent) 'LICENSE'
    $licenseDestination = Join-Path $stage 'LICENSE-Node.js.txt'
    if (Test-Path -LiteralPath $nodeLicense) {
        Copy-Item -LiteralPath $nodeLicense -Destination $licenseDestination
    } else {
        $version = & $node --version
        Invoke-WebRequest "https://raw.githubusercontent.com/nodejs/node/$version/LICENSE" `
            -UseBasicParsing -OutFile $licenseDestination
    }

    $unverifiedZip = Join-Path $work (Split-Path $zip -Leaf)
    tar.exe -a -cf $unverifiedZip -C $stage .
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the portable ZIP' }

    # Launch from a freshly extracted path containing spaces, with no npm on the start path.
    $unpacked = Join-Path $work 'portable smoke test'
    Expand-Archive -LiteralPath $unverifiedZip -DestinationPath $unpacked
    $env:PORT = '0'
    $env:CHATGPT_EXPORT_DATA_DIR = Join-Path $unpacked 'data'
    $stdout = Join-Path $work 'reader.stdout.log'
    $stderr = Join-Path $work 'reader.stderr.log'
    $server = Start-Process -FilePath $env:ComSpec -ArgumentList '/d', '/c', 'Start-ChatGPT-Archive.cmd' `
        -WorkingDirectory $unpacked -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
    $address = $null
    for ($attempt = 0; $attempt -lt 40; $attempt++) {
        $log = Get-Content -LiteralPath $stdout -Raw
        if ($log -match 'ChatGPT SQLite Reader: (http://127\.0\.0\.1:\d+)') {
            $address = $Matches[1]
            break
        }
        if ($server.HasExited) { break }
        Start-Sleep -Milliseconds 250
    }
    if (-not $address) {
        Get-Content -LiteralPath $stdout, $stderr
        throw 'The portable reader did not start'
    }
    $health = Invoke-RestMethod "$address/api/health" -TimeoutSec 5
    if (-not $health.ok) { throw 'The portable reader health check failed' }
    Invoke-WebRequest $address -UseBasicParsing -TimeoutSec 5 | Out-Null
    Move-Item -LiteralPath $unverifiedZip -Destination $zip -Force
    Write-Output "Portable ZIP verified: $zip"
} finally {
    if ($server -and -not $server.HasExited) {
        taskkill.exe /PID $server.Id /T /F | Out-Null
    }
    $env:PORT = $originalPort
    $env:CHATGPT_EXPORT_DATA_DIR = $originalDataDir
    if (Test-Path -LiteralPath $work) {
        Remove-Item -LiteralPath $work -Recurse -Force
    }
}
