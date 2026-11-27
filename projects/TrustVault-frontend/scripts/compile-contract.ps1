$ErrorActionPreference = 'Stop'
$projectPath = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$linux = "/mnt/$($projectPath.Substring(0, 1).ToLower())$($projectPath.Substring(2).Replace('\', '/'))"
wsl.exe -d Ubuntu -- /home/saad/.local/bin/compact compile "$linux/contracts/trustvault.compact" "$linux/contracts/managed/trustvault"
if ($LASTEXITCODE -ne 0) { throw "Compact compilation failed ($LASTEXITCODE)" }
