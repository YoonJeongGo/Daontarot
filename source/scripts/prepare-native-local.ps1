$ErrorActionPreference = 'Stop'
$taskRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$evidenceRoot = Join-Path $taskRoot '.local\integration-2026-10-26'
$runtimeRoot = Join-Path $taskRoot '.local\tools\postgresql-17.11-3-20261026\engine\pgsql'
$clusterPath = Join-Path $evidenceRoot 'native-pg17-cluster'
$passwordPath = Join-Path $evidenceRoot 'native-pg17-password.local-secret'
$postgresPort = 54426
$databaseName = 'daon_integration_20261026'
$databaseUser = 'daon_local_admin'
New-Item -ItemType Directory -Force -Path $evidenceRoot | Out-Null
if (-not (Test-Path -LiteralPath (Join-Path $runtimeRoot 'bin/initdb.exe'))) { throw 'First install the verified portable PostgreSQL binaries described in CODEX_DB_READINESS.md.' }
if (Test-Path -LiteralPath $clusterPath) { throw 'New cluster path already exists; preserving it.' }
if (Test-Path -LiteralPath $passwordPath) { throw 'Password file already exists; preserving it.' }
$listenerProbe = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $postgresPort)
try { $listenerProbe.Start() } finally { $listenerProbe.Stop() }
$passwordBytes = [System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32)
[System.IO.File]::WriteAllText($passwordPath, [Convert]::ToHexString($passwordBytes), [System.Text.UTF8Encoding]::new($false))
$identityName = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
& icacls.exe $passwordPath /inheritance:r /grant:r "${identityName}:(F)" | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Could not restrict the temporary credential file ACL.' }
$initLog = Join-Path $evidenceRoot 'native-pg17-initdb.log'
& (Join-Path $runtimeRoot 'bin\initdb.exe') -D $clusterPath -U $databaseUser --encoding=UTF8 --locale=C --auth-host=scram-sha-256 --auth-local=scram-sha-256 "--pwfile=$passwordPath" *> $initLog
if ($LASTEXITCODE -ne 0) { throw "Native initdb failed. Review $initLog (no password is logged)." }
$configPath = Join-Path $clusterPath 'postgresql.conf'
Add-Content -LiteralPath $configPath -Value @"

# Daon isolated synthetic test cluster; no service registration or remote bind.
listen_addresses = '127.0.0.1'
port = $postgresPort
max_connections = 20
log_statement = 'none'
log_min_error_statement = 'panic'
"@
$serverLog = Join-Path $evidenceRoot 'native-pg17-server.log'
$startStdout = Join-Path $evidenceRoot 'native-pg17-start.stdout.log'
$startStderr = Join-Path $evidenceRoot 'native-pg17-start.stderr.log'
$startProcess = Start-Process -FilePath (Join-Path $runtimeRoot 'bin\pg_ctl.exe') -ArgumentList @('start', '-w', '-t', '20', '-D', $clusterPath, '-l', $serverLog) -WindowStyle Hidden -PassThru -RedirectStandardOutput $startStdout -RedirectStandardError $startStderr
if (-not $startProcess.WaitForExit(30000)) { throw 'pg_ctl start did not complete within 30 seconds.' }
if ($startProcess.ExitCode -ne 0) { throw "Native PostgreSQL start failed. Review $startStdout and $startStderr." }
$priorPassword = $env:PGPASSWORD
try {
  $env:PGPASSWORD = [System.IO.File]::ReadAllText($passwordPath).Trim()
  & (Join-Path $runtimeRoot 'bin\createdb.exe') -h 127.0.0.1 -p $postgresPort -U $databaseUser $databaseName
  if ($LASTEXITCODE -ne 0) { throw 'Isolated test database creation failed.' }
  $ready = & (Join-Path $runtimeRoot 'bin\psql.exe') -X -h 127.0.0.1 -p $postgresPort -U $databaseUser -d $databaseName -A -t -v ON_ERROR_STOP=1 -c "SELECT current_setting('server_version'), current_database(), inet_server_addr(), inet_server_port(), current_setting('listen_addresses');"
  if ($LASTEXITCODE -ne 0) { throw 'Isolated test database readiness query failed.' }
  $ready
} finally { $env:PGPASSWORD = $priorPassword }
$connectionReference = [ordered]@{
  createdAt = (Get-Date).ToString('o')
  engine = 'Native PostgreSQL 17.11 standalone; not Supabase services'
  host = '127.0.0.1'
  port = $postgresPort
  database = $databaseName
  username = $databaseUser
  passwordFile = $passwordPath
  binaryDirectory = (Join-Path $runtimeRoot 'bin')
  clusterDirectory = $clusterPath
  serverLog = $serverLog
  isolation = 'New synthetic local cluster, SCRAM, loopback-only, no external DB connection'
  windowsServiceRegistered = $false
  productionChanges = 0
  supabaseAuthStorageRealtimeValidated = $false
  binarySource = 'https://get.enterprisedb.com/postgresql/postgresql-17.11-3-windows-x64-binaries.zip'
  archiveBytes = 341325378
  archiveSha256 = '4b8db0930c38f6ef845db919551dedda3b6b845aeb0927b3d79a6e8e9e4537cf'
  officialChecksumSource = 'https://github.com/EnterpriseDB/edb-installers/issues/682'
}
$connectionReference | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $evidenceRoot 'native-pg17-connection-reference.json') -Encoding utf8
$connectionReference | ConvertTo-Json -Depth 4
