$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

$env:SIDENOTE_WIN = "1"
npm ci --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm run build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

cargo build --release --manifest-path win/Cargo.toml
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if (Test-Path dist) { Remove-Item -Recurse -Force dist }
New-Item -ItemType Directory -Path dist | Out-Null
Copy-Item win/target/release/Sidenote.exe dist/Sidenote.exe
Compress-Archive -Path dist/Sidenote.exe -DestinationPath dist/Sidenote-Windows.zip -Force
Write-Host "Built dist/Sidenote.exe"
