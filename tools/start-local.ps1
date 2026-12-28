[CmdletBinding()]
param(
    [ValidateRange(1,65535)][int]$Port = 5180,
    [switch]$NoBrowser,
    [switch]$Full,
    [switch]$PrepareOnly
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$source = Join-Path $root 'source'
$local = Join-Path $root '.local'
$node = Join-Path $local 'node-v24.22.3\node.exe'
$bun = Join-Path $local 'bun-1.4.4\bun.exe'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

function Install-PinnedTool($Name, $Destination, $Uri, $ArchiveHash, $BinaryHash, $Member) {
    if ((Test-Path -LiteralPath $Destination -PathType Leaf) -and
        (Get-FileHash -LiteralPath $Destination -Algorithm SHA256).Hash -eq $BinaryHash) { return }
    $temp = Join-Path $local ([Guid]::NewGuid().ToString('N'))
    $zip = "$temp.zip"
    $binary = "$temp.exe"
    try {
        Write-Host "Downloading $Name from its official distribution..."
        Invoke-WebRequest -UseBasicParsing -Uri $Uri -OutFile $zip
        if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $ArchiveHash) {
            throw "Downloaded $Name archive has an unexpected SHA-256."
        }
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $package = [IO.Compression.ZipFile]::OpenRead($zip)
        try {
            $entry = $package.GetEntry($Member)
            if ($null -eq $entry) { throw "Missing $Member in $Name distribution." }
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $binary)
        } finally { $package.Dispose() }
        if ((Get-FileHash -LiteralPath $binary -Algorithm SHA256).Hash -ne $BinaryHash) {
            throw "Unexpected executable SHA-256 for $Name."
        }
        [void][IO.Directory]::CreateDirectory((Split-Path -Parent $Destination))
        Copy-Item -LiteralPath $binary -Destination $Destination -Force
    } finally {
        foreach ($file in @($binary,$zip)) {
            if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force }
        }
    }
}

try {
    if (-not [Environment]::Is64BitOperatingSystem) { throw 'This launcher requires 64-bit Windows.' }
    [void][IO.Directory]::CreateDirectory($local)
    $lock = [IO.File]::Open((Join-Path $local 'setup.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
    try {
        Install-PinnedTool 'Node.js 24.22.3' $node 'https://nodejs.org/dist/v24.22.3/node-v24.22.3-win-x64.zip' 'E612AF99F626AB415EA225AF6BCE5C971FEB448CB5CAE250BB1C3FA50C5F7D9F' '86FC4785327DB5F5C7558DC6156C543B433C313E813A222E088086222AB4AFA6' 'node-v24.22.3-win-x64/node.exe'
        Install-PinnedTool 'Bun 1.4.4' $bun 'https://github.com/oven-sh/bun/releases/download/bun-v1.4.4/bun-windows-x64.zip' 'CD2C0FCCC78F3EDE1F50CA827A15F063EDA13D4D150A3D0674F4F6E323D864A5' 'CB1D8E6564E655E49D30CEAD359750A1CBBD12F42651CAA4B62244D7BD93C244' 'bun-windows-x64/bun.exe'
        $env:PATH = (Split-Path -Parent $node) + ';' + (Split-Path -Parent $bun) + ';' + $env:PATH
        $env:WRANGLER_SEND_METRICS = 'false'
        $env:BUN_INSTALL_CACHE_DIR = Join-Path $local 'bun-cache'
        $env:BUN_TMPDIR = Join-Path $local 'bun-tmp'
        [void][IO.Directory]::CreateDirectory($env:BUN_TMPDIR)
        if ((& $node --version) -ne 'v24.22.3' -or (& $bun --version) -ne '1.4.4') { throw 'The pinned tools could not run on this PC.' }
        Set-Location -LiteralPath $source
        $pkg=Get-Content -LiteralPath 'package.json' -Encoding UTF8 -Raw | ConvertFrom-Json
        if ($pkg.packageManager -ne 'bun@1.4.4') { throw 'The package manager pin has changed. Check package.json before continuing.' }
        # A fresh installation opens the app without the test, audit and deployment tools.
        # Keep existing full installations intact, including folders installed by hand.
        $testRunner = Join-Path $source 'node_modules\vitest\vitest.mjs'
        $useFull = $Full -or (Test-Path -LiteralPath $testRunner -PathType Leaf)
        $mode = if ($useFull) { 'full' } else { 'app' }
        $wanted = $mode + '-' + (Get-FileHash -LiteralPath 'package.json').Hash +
                  (Get-FileHash -LiteralPath 'bun.lock').Hash + (Get-FileHash -LiteralPath 'bunfig.toml').Hash
        $marker = Join-Path $local 'dependencies.sha256'
        $stamp = if (Test-Path -LiteralPath $marker) { [IO.File]::ReadAllText($marker) } else { '' }
        $vite = Join-Path $source 'node_modules\vite\bin\vite.js'
        if ($stamp -ne $wanted -or -not (Test-Path -LiteralPath $vite -PathType Leaf) -or
            ($useFull -and -not (Test-Path -LiteralPath $testRunner -PathType Leaf))) {
            Write-Host "Installing $mode dependencies from bun.lock..."
            $installArgs = @('install', '--frozen-lockfile', '--ignore-scripts')
            if (-not $useFull) { $installArgs += @('--omit', 'dev', '--omit', 'peer') }
            & $bun @installArgs
            if ($LASTEXITCODE -ne 0) { throw "Dependency installation failed (exit $LASTEXITCODE). Check your connection and run start-local.cmd again." }
            if (-not (Test-Path -LiteralPath $vite -PathType Leaf) -or
                ($useFull -and -not (Test-Path -LiteralPath $testRunner -PathType Leaf))) {
                throw 'Installed files are incomplete. Run start-full.cmd to retry with all tools.'
            }
            [IO.File]::WriteAllText($marker, $wanted)
        }
        Write-Host "Dependency mode: $mode"
    } finally { $lock.Dispose() }
    if ($PrepareOnly) { Write-Host 'Ready.'; exit 0 }
    $argsVite=@($vite,'dev','--host','127.0.0.1','--port',"$Port",'--strictPort')
    if (-not $NoBrowser) { $argsVite+='--open' }
    Write-Host "Daon Tarot: http://127.0.0.1:$Port/  (Ctrl+C to stop)"
    & $node @argsVite
    exit $LASTEXITCODE
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}
