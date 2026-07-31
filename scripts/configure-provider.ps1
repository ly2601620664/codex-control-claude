param(
  [string]$BaseUrl,
  [string]$Model,
  [ValidateSet('Bearer', 'ApiKey')]
  [string]$AuthType,
  [Security.SecureString]$Credential,
  [string]$ConfigPath
)

$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Get-DefaultConfigPath {
  $userProfile = [Environment]::GetFolderPath('UserProfile')
  return Join-Path $userProfile '.codex\plugin-data\codex-control-claude\provider.json'
}

function Read-RequiredValue([string]$Prompt) {
  do {
    $value = (Read-Host $Prompt).Trim()
  } while ([string]::IsNullOrWhiteSpace($value))
  return $value
}

function Test-ProviderUrl([string]$Value) {
  $uri = $null
  if (-not [Uri]::TryCreate($Value, [UriKind]::Absolute, [ref]$uri)) {
    throw 'Base URL must be an absolute URL.'
  }
  if ($uri.Scheme -notin @('https', 'http')) {
    throw 'Base URL must use HTTPS; HTTP is allowed only for loopback testing.'
  }
  if ($uri.Scheme -eq 'http' -and -not $uri.IsLoopback) {
    throw 'A remote third-party API must use HTTPS.'
  }
  if (-not [string]::IsNullOrEmpty($uri.UserInfo) -or
      -not [string]::IsNullOrEmpty($uri.Query) -or
      -not [string]::IsNullOrEmpty($uri.Fragment)) {
    throw 'Base URL must not contain user info, a query, or a fragment.'
  }
  return $Value.TrimEnd('/')
}

if ([string]::IsNullOrWhiteSpace($ConfigPath)) {
  $ConfigPath = Get-DefaultConfigPath
}
if ([string]::IsNullOrWhiteSpace($BaseUrl)) {
  $BaseUrl = Read-RequiredValue 'Third-party Base URL (Anthropic Messages API compatible)'
}
if ([string]::IsNullOrWhiteSpace($Model)) {
  $Model = Read-RequiredValue 'Provider model name'
}
if ([string]::IsNullOrWhiteSpace($AuthType)) {
  do {
    $choice = (Read-Host 'Authentication (1=Bearer, 2=x-api-key)').Trim()
  } while ($choice -notin @('1', '2'))
  $AuthType = if ($choice -eq '1') { 'Bearer' } else { 'ApiKey' }
}
$ownsCredential = $null -eq $Credential
if ($ownsCredential) {
  $Credential = Read-Host 'API credential (input is hidden)' -AsSecureString
}
if ($Credential.Length -eq 0) {
  throw 'API credential must not be empty.'
}

$BaseUrl = Test-ProviderUrl $BaseUrl.Trim()
$Model = $Model.Trim()
if ($Model.Length -gt 200 -or $Model -match '[\x00-\x1f\x7f]') {
  throw 'Model name is invalid.'
}

$encryptedCredential = ConvertFrom-SecureString -SecureString $Credential
$config = [ordered]@{
  schemaVersion = 1
  baseUrl = $BaseUrl
  model = $Model
  authType = $AuthType
  encryptedCredential = $encryptedCredential
}

$parent = Split-Path -Parent $ConfigPath
New-Item -ItemType Directory -Path $parent -Force | Out-Null
$temporaryPath = Join-Path $parent ('.provider-{0}.tmp' -f [Guid]::NewGuid().ToString('N'))
try {
  $config | ConvertTo-Json | Set-Content -LiteralPath $temporaryPath -Encoding UTF8
  Move-Item -LiteralPath $temporaryPath -Destination $ConfigPath -Force
}
finally {
  if (Test-Path -LiteralPath $temporaryPath) {
    Remove-Item -LiteralPath $temporaryPath -Force
  }
  if ($ownsCredential) {
    $Credential.Dispose()
  }
}

Write-Host 'Third-party API configured.'
Write-Host "Configuration: $ConfigPath"
Write-Host 'The credential is protected with Windows current-user DPAPI.'
