#Requires -Version 7.4
param(
    [string]$EnvironmentName = $env:AZURE_ENV_NAME,
    [ValidateSet('dev', 'stg', 'prod', IgnoreCase = $false)]
    [string]$Profile
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'local-environment.ps1')
if (!$Profile) {
    if ($EnvironmentName -cnotin 'dev', 'stg', 'prod') { throw 'Choose -Profile dev, stg or prod.' }
    $Profile = $EnvironmentName
}
$directory = Get-VivantEnvironmentDirectory $EnvironmentName -Initialize
$file = Join-Path $directory 'params.local.json'
if (Test-Path -LiteralPath $file) {
    Write-Output 'Existing params.local.json was preserved.'
    return
}
$template = Join-Path $PSScriptRoot "../../params/$Profile.example.json"
$settings = Get-Content -LiteralPath $template -Raw | ConvertFrom-Json -AsHashtable
$settings.environmentName = $EnvironmentName
$settings['$schema'] = '../../params/params.schema.json'
$settings.Remove('$comment')
# CreateNew keeps simultaneous setup commands from replacing an existing input.
$options = [IO.FileStreamOptions]@{ Mode = 'CreateNew'; Access = 'Write'; Share = 'None' }
if (!$IsWindows) { $options.UnixCreateMode = [IO.UnixFileMode]384 }
$stream = [IO.FileStream]::new($file, $options)
try {
    $stream.Write([Text.Encoding]::UTF8.GetBytes(($settings | ConvertTo-Json -Depth 32) + [Environment]::NewLine))
} finally {
    $stream.Dispose()
}
Write-Output 'Created params.local.json from the public example. Set deployment values in .local only.'
