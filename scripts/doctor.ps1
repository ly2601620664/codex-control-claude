param(
  [string]$PluginRoot = (Split-Path -Parent $PSScriptRoot),
  [string]$ConfigPath,
  [switch]$SkipNetwork
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$checks = [System.Collections.Generic.List[object]]::new()

function Add-Check([string]$Name, [bool]$Required, [bool]$Passed, [string]$Detail) {
  $checks.Add([pscustomobject]@{
    Name = $Name
    Required = $Required
    Passed = $Passed
    Detail = $Detail
  })
}

function Find-Command([string[]]$Names) {
  foreach ($name in $Names) {
    $command = Get-Command $name -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }
  }
  return $null
}

function Get-DefaultConfigPath {
  $userProfile = [Environment]::GetFolderPath('UserProfile')
  return Join-Path $userProfile '.codex\plugin-data\codex-control-claude\provider.json'
}

function Find-NativeClaudeExecutable {
  $direct = Get-Command 'claude.exe' -ErrorAction SilentlyContinue
  if ($null -ne $direct -and
      $direct.Source.EndsWith('.exe', [StringComparison]::OrdinalIgnoreCase) -and
      (Test-Path -LiteralPath $direct.Source -PathType Leaf)) {
    return $direct.Source
  }

  foreach ($wrapperName in @('claude.cmd', 'claude')) {
    $wrapper = Get-Command $wrapperName -ErrorAction SilentlyContinue
    if ($null -eq $wrapper -or [string]::IsNullOrWhiteSpace($wrapper.Source)) { continue }
    $candidate = Join-Path (Split-Path -Parent $wrapper.Source) 'node_modules\@anthropic-ai\claude-code\bin\claude.exe'
    if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
  }
  return $null
}

if ([string]::IsNullOrWhiteSpace($ConfigPath)) {
  $ConfigPath = Get-DefaultConfigPath
}

$node = Find-Command @('node.exe', 'node')
$npm = Find-Command @('npm.cmd', 'npm')
$npx = Find-Command @('npx.cmd', 'npx')
$claude = Find-Command @('claude.exe', 'claude.cmd', 'claude')
$claudeNative = Find-NativeClaudeExecutable
$codex = Find-Command @('codex.cmd', 'codex')
if (-not $codex -and (Test-Path -LiteralPath 'C:\Users\ASUS\.codex\cli-npm\codex.cmd')) {
  $codex = 'C:\Users\ASUS\.codex\cli-npm\codex.cmd'
}
$gitBash = 'C:\Program Files\Git\bin\bash.exe'

$nodeVersion = if ($node) { (& $node --version | Out-String).Trim() } else { 'not found' }
Add-Check 'Node.js' $true ([bool]$node) $nodeVersion
Add-Check 'npm' $true ([bool]$npm) $(if ($npm) { $npm } else { 'not found' })
Add-Check 'npx' $true ([bool]$npx) $(if ($npx) { $npx } else { 'not found' })
Add-Check 'Claude Code CLI' $true ([bool]$claude) $(if ($claude) { $claude } else { 'not found' })
Add-Check 'Claude native executable' $true ([bool]$claudeNative) $(if ($claudeNative) { $claudeNative } else { 'not found' })
Add-Check 'Git Bash' $true (Test-Path -LiteralPath $gitBash) $gitBash

$manifest = Join-Path $PluginRoot '.codex-plugin\plugin.json'
$mcp = Join-Path $PluginRoot '.mcp.json'
$configureScript = Join-Path $PluginRoot 'scripts\configure-provider.ps1'
$launcherScript = Join-Path $PluginRoot 'scripts\start-mcp.ps1'
Add-Check 'Plugin manifest' $true (Test-Path -LiteralPath $manifest) $manifest
Add-Check 'MCP configuration' $true (Test-Path -LiteralPath $mcp) $mcp
Add-Check 'Provider configurator' $true (Test-Path -LiteralPath $configureScript) $configureScript
Add-Check 'Secure MCP launcher' $true (Test-Path -LiteralPath $launcherScript) $launcherScript

foreach ($jsonPath in @($manifest, $mcp)) {
  if (Test-Path -LiteralPath $jsonPath) {
    try {
      Get-Content -LiteralPath $jsonPath -Raw -Encoding UTF8 | ConvertFrom-Json | Out-Null
      Add-Check "JSON: $(Split-Path -Leaf $jsonPath)" $true $true 'valid JSON'
    }
    catch {
      Add-Check "JSON: $(Split-Path -Leaf $jsonPath)" $true $false $_.Exception.Message
    }
  }
}

Add-Check 'Provider configuration' $true (Test-Path -LiteralPath $ConfigPath -PathType Leaf) $ConfigPath
if (Test-Path -LiteralPath $ConfigPath -PathType Leaf) {
  try {
    $provider = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $validFields = $provider.schemaVersion -eq 1 -and
      -not [string]::IsNullOrWhiteSpace([string]$provider.baseUrl) -and
      -not [string]::IsNullOrWhiteSpace([string]$provider.model) -and
      [string]$provider.authType -in @('Bearer', 'ApiKey') -and
      -not [string]::IsNullOrWhiteSpace([string]$provider.encryptedCredential)
    Add-Check 'Provider fields' $true $validFields $(if ($validFields) { "auth=$($provider.authType); model configured" } else { 'invalid fields' })

    $providerUri = $null
    $validUrl = [Uri]::TryCreate([string]$provider.baseUrl, [UriKind]::Absolute, [ref]$providerUri) -and
      $providerUri.Scheme -in @('https', 'http') -and
      ($providerUri.Scheme -ne 'http' -or $providerUri.IsLoopback) -and
      [string]::IsNullOrEmpty($providerUri.UserInfo) -and
      [string]::IsNullOrEmpty($providerUri.Query) -and
      [string]::IsNullOrEmpty($providerUri.Fragment)
    Add-Check 'Provider Base URL' $true $validUrl 'HTTPS or HTTP loopback; value not displayed'

    $secureCredential = ConvertTo-SecureString ([string]$provider.encryptedCredential)
    $credentialReady = $secureCredential.Length -gt 0
    Add-Check 'Provider credential' $true $credentialReady 'DPAPI decryptable; value not displayed'
    $secureCredential.Dispose()
  }
  catch {
    Add-Check 'Provider configuration parse' $true $false 'invalid or not decryptable by this Windows user'
  }
}

if (-not $SkipNetwork -and $npm) {
  $version = & $npm view '@leo000001/claude-code-mcp@2.8.3' version --json 2>$null
  $packageReady = $LASTEXITCODE -eq 0 -and ($version -join '') -match '2\.8\.3'
  Add-Check 'Pinned npm package' $true $packageReady 'expected 2.8.3'
}

if ($codex) {
  $pluginList = & $codex plugin list 2>&1 | Out-String
  Add-Check 'Global plugin installation' $false ($pluginList -match 'codex-control-claude@personal') 'personal marketplace'
}

$checks | Format-Table -AutoSize
$failed = @($checks | Where-Object { $_.Required -and -not $_.Passed })
if ($failed.Count -gt 0) { exit 1 }
