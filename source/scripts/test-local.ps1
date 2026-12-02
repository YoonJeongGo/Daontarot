[CmdletBinding()]
param(
    [ValidateSet('smoke', 'all')]
    [string]$Suite = 'all',

    [ValidateRange(1, 4)]
    [int]$MaxWorkers = 2,

    [string[]]$TestFile = @(),

    [ValidatePattern('^[A-Za-z0-9_-]*$')]
    [string]$RunName = ''
)

$ErrorActionPreference = 'Stop'
$sourceRoot = Split-Path -Parent $PSScriptRoot
$handoffRoot = Split-Path -Parent $sourceRoot
$localRoot = Join-Path $handoffRoot '.local'
$logRoot = Join-Path $localRoot 'logs'
$tempRoot = Join-Path $localRoot 'tmp'
$vitestPath = Join-Path $sourceRoot 'node_modules\vitest\vitest.mjs'
$configPath = Join-Path $sourceRoot 'vitest.config.ts'
$startedAt = [DateTimeOffset]::Now
$sourceHashBefore = & node (Join-Path $PSScriptRoot 'source-fingerprint.mjs')
if ($LASTEXITCODE -ne 0) { throw 'Source fingerprint failed' }
$label = if ($RunName) { $RunName } elseif ($TestFile.Count) { 'targeted' } else { $Suite }
$runId = 'test-' + $label + '-' + $startedAt.ToString('yyyyMMdd-HHmmss-fff')
$logPath = Join-Path $logRoot "$runId.log"
$jsonPath = Join-Path $logRoot "$runId.json"
$metadataPath = Join-Path $logRoot "$runId.run.json"
if ($TestFile.Count -and $Suite -eq 'smoke') {
    throw 'Use either -Suite smoke or -TestFile, not both.'
}
if (@($TestFile | Where-Object { $_.StartsWith('-') }).Count) {
    throw '-TestFile accepts test path filters, not Vitest flags.'
}

# These settings can connect a test or its imported modules to a live service.
# Match names only: credential values must never appear in this script's output.
$serviceNamePattern = '(?i)(SUPABASE|LOVABLE|KAKAO|TOSS|RESEND|PAYMENT|WEBHOOK|^ALERT_EMAIL_|^DATABASE_|^DB_|^PG(?:HOST|PORT|USER|PASSWORD|DATABASE|SERVICE|PASSFILE)|^E2E_ADMIN_|^E2E_BASE_URL$|^CLEANUP_ALERT_CONFIG_NOTIFY)'

function Assert-EmptyServiceEnvFiles {
    $blocked = [System.Collections.Generic.List[string]]::new()
    $envFiles = Get-ChildItem -LiteralPath $sourceRoot -Force -File |
        Where-Object { $_.Name -eq '.env' -or $_.Name.StartsWith('.env.') }

    foreach ($envFile in $envFiles) {
        $lineNumber = 0
        foreach ($line in Get-Content -LiteralPath $envFile.FullName -Encoding UTF8) {
            $lineNumber++
            if ($line -notmatch '^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*(?:=\s*|:\s+)(.*)$') {
                continue
            }

            $name = $Matches[1]
            $rawValue = $Matches[2].Trim()
            if ($name -notmatch $serviceNamePattern) { continue }

            # Accept only demonstrably empty values, including quoted blanks.
            # Any other value (also variable expansion or multiline starts)
            # is rejected before Vitest can load Vite's dotenv configuration.
            $isEmpty = $rawValue -match '^(?:#.*)?$' -or
                $rawValue -match '^"\s*"\s*(?:#.*)?$' -or
                $rawValue -match "^'\s*'\s*(?:#.*)?$"
            if (-not $isEmpty) {
                $blocked.Add("$($envFile.Name):${lineNumber} ($name)")
            }
        }
    }

    if ($blocked.Count -gt 0) {
        throw ("Local tests stopped: service settings are nonempty in env files. " +
            "Use an isolated blank local environment first. Values were not printed. Entries: " +
            ($blocked -join ', '))
    }
}

if (-not (Test-Path -LiteralPath $vitestPath -PathType Leaf)) {
    throw 'Vitest is not installed. Install the project dependencies from source first (bun install --frozen-lockfile), then rerun scripts/test-local.ps1.'
}
$nodeCommand = Get-Command node -CommandType Application -ErrorAction SilentlyContinue |
    Select-Object -First 1
if (-not $nodeCommand) {
    throw 'Node.js is not available on PATH. Install the project-compatible Node.js runtime before running local tests.'
}
Assert-EmptyServiceEnvFiles

$environmentSnapshot = @{}
$environmentNames = [System.Collections.Generic.HashSet[string]]::new(
    [System.StringComparer]::OrdinalIgnoreCase
)
foreach ($entry in Get-ChildItem Env:) {
    if ($entry.Name -match $serviceNamePattern -or
        $entry.Name -match '^(A11Y_|CLEANUP_ALERT_)') {
        [void]$environmentNames.Add($entry.Name)
    }
}
foreach ($name in @('TMP', 'TEMP', 'TMPDIR', 'NODE_ENV', 'A11Y_METRICS_WEBHOOK_URL', 'A11Y_TEST_NODE_BIN')) {
    [void]$environmentNames.Add($name)
}
foreach ($name in $environmentNames) {
    $environmentSnapshot[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}

$exitCode = 1
$previousLocation = Get-Location
try {
    [void][System.IO.Directory]::CreateDirectory($logRoot)
    [void][System.IO.Directory]::CreateDirectory($tempRoot)
    foreach ($name in $environmentNames) {
        [Environment]::SetEnvironmentVariable($name, $null, 'Process')
    }
    foreach ($name in @('TMP', 'TEMP', 'TMPDIR')) {
        [Environment]::SetEnvironmentVariable($name, $tempRoot, 'Process')
    }
    [Environment]::SetEnvironmentVariable('NODE_ENV', 'test', 'Process')
    [Environment]::SetEnvironmentVariable('A11Y_METRICS_WEBHOOK_URL', '', 'Process')
    [Environment]::SetEnvironmentVariable('A11Y_TEST_NODE_BIN', $nodeCommand.Source, 'Process')

    Set-Location -LiteralPath $sourceRoot
    $vitestArguments = @(
        $vitestPath, 'run', '--config', $configPath,
        '--maxWorkers', [string]$MaxWorkers,
        '--reporter=default', '--reporter=json', '--outputFile', $jsonPath
    )
    if ($TestFile.Count) {
        $vitestArguments += $TestFile
    }
    elseif ($Suite -eq 'smoke') {
        $vitestArguments += @(
            'src/server/report-payment.test.ts',
            'src/lib/format-booking-date.test.ts',
            'src/hooks/use-debounced-page-reset.test.ts'
        )
    }

    Write-Host "Running local $label tests with $MaxWorkers workers."
    Write-Host "Temporary files: $tempRoot"
    Write-Host "Log: $logPath"
    Write-Host "JSON report: $jsonPath"

    # Native stderr can contain ordinary test warnings, especially in Windows
    # PowerShell. Let Vitest's exit code determine success instead of treating
    # every stderr line as a terminating PowerShell error.
    $savedErrorAction = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        & $nodeCommand.Source @vitestArguments 2>&1 | Tee-Object -FilePath $logPath
        $exitCode = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $savedErrorAction
    }
}
finally {
    if ($vitestArguments) {
        $databaseEvidence = 'NONE; no external DB connection; service environment cleared; local mocks'
        if (Test-Path -LiteralPath $jsonPath) {
            try {
                $testReport = Get-Content -LiteralPath $jsonPath -Raw | ConvertFrom-Json
                $localDbFiles = @($testReport.testResults | Where-Object { $_.name -match '(?i)([/\\]db[/\\]|[-.]db[.-]|database)' })
                if ($localDbFiles.Count -gt 0) {
                    $databaseEvidence = 'LOCAL in-memory PostgreSQL (PGlite) subset plus mocks; synthetic auth/storage fixtures; no external DB connection'
                }
            }
            catch {
                $databaseEvidence = 'No external DB connection; report unavailable for local fixture classification'
            }
        }
        [ordered]@{
            startedAt = $startedAt.ToString('o')
            sourceHashBefore = $sourceHashBefore
            sourceHashAfter = (& node (Join-Path $PSScriptRoot 'source-fingerprint.mjs'))
            finishedAt = [DateTimeOffset]::Now.ToString('o')
            workingDirectory = $sourceRoot
            executable = $nodeCommand.Source
            arguments = $vitestArguments
            exitCode = $exitCode
            database = $databaseEvidence
            logPath = $logPath
            jsonPath = $jsonPath
        } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $metadataPath -Encoding UTF8
    }
    Set-Location -LiteralPath $previousLocation.Path
    foreach ($name in $environmentNames) {
        [Environment]::SetEnvironmentVariable($name, $environmentSnapshot[$name], 'Process')
    }
}

exit $exitCode
