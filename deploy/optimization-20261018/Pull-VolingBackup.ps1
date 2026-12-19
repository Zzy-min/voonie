$ErrorActionPreference = 'Stop'
$backupRoot = 'C:\Users\Lenovo\VolingBackups'
$scpPath = Join-Path $env:WINDIR 'System32\OpenSSH\scp.exe'
trap {
    @{status='failed'; checkedAt=(Get-Date).ToString('o'); error=$_.Exception.Message} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $backupRoot 'last-run.json') -Encoding utf8
    Write-Error $_ -ErrorAction Continue
    exit 1
}
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
$destination = Join-Path $backupRoot $stamp
New-Item -ItemType Directory -Path $destination | Out-Null
& $scpPath -q -F 'C:\Users\Lenovo\.ssh\config' -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=15 -o ServerAliveInterval=15 -o ServerAliveCountMax=2 'xiangqi-vps:/var/backups/voling/latest.tar.gz' (Join-Path $destination 'latest.tar.gz')
if ($LASTEXITCODE -ne 0) { throw 'Backup download failed' }
& $scpPath -q -F 'C:\Users\Lenovo\.ssh\config' -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=15 -o ServerAliveInterval=15 -o ServerAliveCountMax=2 'xiangqi-vps:/var/backups/voling/latest.sha256' (Join-Path $destination 'latest.sha256')
if ($LASTEXITCODE -ne 0) { throw 'Checksum download failed' }
$expected = ((Get-Content -LiteralPath (Join-Path $destination 'latest.sha256') -Raw).Trim() -split '\s+')[0]
$actual = (Get-FileHash -LiteralPath (Join-Path $destination 'latest.tar.gz') -Algorithm SHA256).Hash
if ($expected -ne $actual) { throw 'Backup checksum mismatch; retain files for investigation' }
$verification = & python (Join-Path $PSScriptRoot 'verify_backup.py') (Join-Path $destination 'latest.tar.gz')
if ($LASTEXITCODE -ne 0) { throw 'Backup restore verification failed' }
$details = $verification | ConvertFrom-Json
$record = [ordered]@{ status=$(if ($details.media_complete) {'verified'} else {'verified_with_preexisting_missing_media'}); checkedAt=(Get-Date).ToString('o'); path=$destination; sha256=$actual; verification=$details }
$record | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $backupRoot 'last-success.json') -Encoding utf8
$record | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $backupRoot 'last-run.json') -Encoding utf8
$record | ConvertTo-Json
