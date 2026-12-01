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
$runtime = Join-Path $stage 'reader-runtime'
$target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $repo 'src-tauri/target' }
$desktop = Join-Path $target 'release/chatgpt-archive.exe'
$output = Join-Path $repo 'dist'
$zip = Join-Path $output 'ChatGPT-Archive-Windows-x64-Portable.zip'
$server = $null
$originalDataDir = $env:CHATGPT_EXPORT_DATA_DIR
$originalSmokeFile = $env:CHATGPT_ARCHIVE_SMOKE_FILE

try {
    New-Item -ItemType Directory -Path $runtime, $output -Force | Out-Null
    foreach ($item in @('app', 'server', 'node_modules', 'package.json')) {
        Copy-Item -LiteralPath (Join-Path $repo $item) -Destination $runtime -Recurse
    }
    foreach ($item in @('LICENSE', 'NOTICE.md')) {
        Copy-Item -LiteralPath (Join-Path $repo $item) -Destination $stage
    }
    Copy-Item -LiteralPath $desktop -Destination (Join-Path $stage 'ChatGPT Archive.exe')
    Copy-Item -LiteralPath $node -Destination (Join-Path $runtime 'node.exe')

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

    # Launch the desktop window from a freshly extracted path containing spaces.
    $unpacked = Join-Path $work 'portable smoke test'
    Expand-Archive -LiteralPath $unverifiedZip -DestinationPath $unpacked
    $env:CHATGPT_EXPORT_DATA_DIR = Join-Path $unpacked 'data'
    $env:CHATGPT_ARCHIVE_SMOKE_FILE = Join-Path $work 'desktop-ready.txt'
    $server = Start-Process -FilePath (Join-Path $unpacked 'ChatGPT Archive.exe') -WorkingDirectory $unpacked -PassThru
    $address = $null
    for ($attempt = 0; $attempt -lt 120; $attempt++) {
        if (Test-Path -LiteralPath $env:CHATGPT_ARCHIVE_SMOKE_FILE) {
            $ready = Get-Content -LiteralPath $env:CHATGPT_ARCHIVE_SMOKE_FILE -Raw
            if ($ready -like 'ERROR:*') { throw $ready }
            if ($ready -match '^http://127\.0\.0\.1:\d+$') {
                $address = $ready
                break
            }
        }
        if ($server.HasExited) { break }
        Start-Sleep -Milliseconds 250
    }
    if (-not $address) { throw 'The portable desktop window did not load the reader' }
    $health = Invoke-RestMethod "$address/api/health" -TimeoutSec 5
    if (-not $health.ok) { throw 'The portable reader health check failed' }
    Invoke-WebRequest $address -UseBasicParsing -TimeoutSec 5 | Out-Null
    Move-Item -LiteralPath $unverifiedZip -Destination $zip -Force
    Write-Output "Portable ZIP verified: $zip"
} finally {
    if ($server -and -not $server.HasExited) {
        taskkill.exe /PID $server.Id /T /F | Out-Null
    }
    $env:CHATGPT_EXPORT_DATA_DIR = $originalDataDir
    $env:CHATGPT_ARCHIVE_SMOKE_FILE = $originalSmokeFile
    if (Test-Path -LiteralPath $work) {
        Remove-Item -LiteralPath $work -Recurse -Force
    }
}
