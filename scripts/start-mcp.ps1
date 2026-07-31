param(
  [string]$ConfigPath
)

$ErrorActionPreference = 'Stop'

function Get-DefaultConfigPath {
  $userProfile = [Environment]::GetFolderPath('UserProfile')
  return Join-Path $userProfile '.codex\plugin-data\codex-control-claude\provider.json'
}

function Get-ProviderConfig([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
    throw 'PROVIDER_CONFIG_MISSING: run scripts\configure-provider.ps1 first.'
  }

  try {
    $config = Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
  }
  catch {
    throw 'PROVIDER_CONFIG_INVALID: provider configuration is not valid JSON.'
  }

  if ($config.schemaVersion -ne 1 -or
      [string]::IsNullOrWhiteSpace([string]$config.baseUrl) -or
      [string]::IsNullOrWhiteSpace([string]$config.model) -or
      [string]::IsNullOrWhiteSpace([string]$config.encryptedCredential) -or
      [string]$config.authType -notin @('Bearer', 'ApiKey')) {
    throw 'PROVIDER_CONFIG_INVALID: provider fields are invalid; run the configurator again.'
  }

  $uri = $null
  if (-not [Uri]::TryCreate([string]$config.baseUrl, [UriKind]::Absolute, [ref]$uri) -or
      $uri.Scheme -notin @('https', 'http') -or
      ($uri.Scheme -eq 'http' -and -not $uri.IsLoopback) -or
      -not [string]::IsNullOrEmpty($uri.UserInfo) -or
      -not [string]::IsNullOrEmpty($uri.Query) -or
      -not [string]::IsNullOrEmpty($uri.Fragment)) {
    throw 'PROVIDER_CONFIG_INVALID: Base URL must use HTTPS, except for HTTP loopback testing.'
  }
  return $config
}

function ConvertTo-PlainText([Security.SecureString]$SecureValue) {
  $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($SecureValue)
  try {
    return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
  }
  finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
  }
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

  throw 'CLAUDE_NATIVE_EXECUTABLE_MISSING: install the Claude Code native CLI in the current npm prefix.'
}

if ([string]::IsNullOrWhiteSpace($ConfigPath)) {
  $ConfigPath = Get-DefaultConfigPath
}

$environmentNames = @(
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_MODEL',
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
  'CLAUDE_CODE_MCP_DEFAULT_CLAUDE_COMMAND',
  'CLAUDE_CODE_MCP_DEFAULT_CLAUDE_PATH',
  'NO_COLOR'
)
$previousEnvironment = @{}
$secureCredential = $null
$plainCredential = $null

try {
  $config = Get-ProviderConfig $ConfigPath
  try {
    $secureCredential = ConvertTo-SecureString ([string]$config.encryptedCredential)
    if ($secureCredential.Length -eq 0) { throw 'empty credential' }
    $plainCredential = ConvertTo-PlainText $secureCredential
  }
  catch {
    throw 'PROVIDER_CREDENTIAL_INVALID: this Windows user cannot decrypt the credential; run the configurator again.'
  }

  foreach ($name in $environmentNames) {
    $item = Get-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue
    $previousEnvironment[$name] = if ($null -eq $item) {
      [pscustomobject]@{ Exists = $false; Value = $null }
    } else {
      [pscustomobject]@{ Exists = $true; Value = $item.Value }
    }
    Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue
  }

  $env:ANTHROPIC_BASE_URL = [string]$config.baseUrl
  $env:ANTHROPIC_MODEL = [string]$config.model
  if ([string]$config.authType -eq 'Bearer') {
    $env:ANTHROPIC_AUTH_TOKEN = $plainCredential
  } else {
    $env:ANTHROPIC_API_KEY = $plainCredential
  }
  $env:CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'
  $env:CLAUDE_CODE_MCP_DEFAULT_CLAUDE_PATH = Find-NativeClaudeExecutable
  $env:NO_COLOR = '1'

  $npx = Get-Command 'npx.cmd' -ErrorAction SilentlyContinue
  if ($null -eq $npx) {
    $npx = Get-Command 'npx' -ErrorAction SilentlyContinue
  }
  if ($null -eq $npx) {
    throw 'MCP_LAUNCHER_MISSING: npx was not found.'
  }

  & $npx.Source -y '@leo000001/claude-code-mcp@2.8.3'
  if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
  }
}
catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
finally {
  foreach ($name in $environmentNames) {
    if ($previousEnvironment.ContainsKey($name) -and $previousEnvironment[$name].Exists) {
      Set-Item -LiteralPath "Env:$name" -Value $previousEnvironment[$name].Value
    } else {
      Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue
    }
  }
  $plainCredential = $null
  if ($null -ne $secureCredential) {
    $secureCredential.Dispose()
  }
}
