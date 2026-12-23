#Requires -Version 7.4
param([ValidateSet('dev', 'stg', 'prod', IgnoreCase = $false)][string]$Profile)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'local-environment.ps1')
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path

function Assert-VivantSchema([string]$File, [string]$Schema, [string]$Label) {
    if (!(Test-Path -LiteralPath $File -PathType Leaf)) { throw "Missing $Label." }
    # Schema errors may contain deployment input. Limit diagnostics to the public schema.
    try { $valid = Test-Json -LiteralPath $File -SchemaFile $Schema -ErrorAction Stop }
    catch { $valid = $false }
    if (!$valid) { throw "Invalid $Label. Check $([IO.Path]::GetFileName($Schema))." }
}

function Read-VivantNetwork([string]$Value, [int]$MaxPrefix, [string]$Label) {
    $block = [Net.IPNetwork]::Parse('0.0.0.0/0')
    if (![Net.IPNetwork]::TryParse($Value, [ref]$block) -or
        $block.BaseAddress.AddressFamily -ne 'InterNetwork' -or
        $block.ToString() -cne $Value -or $block.PrefixLength -gt $MaxPrefix) {
        throw "Check the IPv4 network boundary and size of $Label."
    }
    return $block
}

function Assert-VivantNetwork($Network) {
    $space = Read-VivantNetwork $Network.addressSpaces[0] 19 'the VNet'
    $private = $false
    foreach ($range in '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16') {
        $allowed = [Net.IPNetwork]::Parse($range)
        if ($allowed.PrefixLength -le $space.PrefixLength -and $allowed.Contains($space.BaseAddress)) { $private = $true }
    }
    $reserved = [Net.IPNetwork]::Parse('172.30.0.0/15')
    if (!$private -or $reserved.Contains($space.BaseAddress) -or $space.Contains($reserved.BaseAddress)) {
        throw 'Use a private VNet outside reserved address ranges.'
    }
    $sizes = @{ agents = 20; containers = 23; postgres = 24; endpoints = 24 }
    $seen = @()
    foreach ($service in $sizes.Keys) {
        $subnet = Read-VivantNetwork $Network.subnetPrefixes.$service $sizes[$service] $service
        if ($space.PrefixLength -gt $subnet.PrefixLength -or !$space.Contains($subnet.BaseAddress)) {
            throw 'The subnets must fit inside the VNet.'
        }
        foreach ($other in $seen) {
            if ($other.Contains($subnet.BaseAddress) -or $subnet.Contains($other.BaseAddress)) {
                throw 'The subnets must not overlap.'
            }
        }
        $seen += $subnet
    }
}

if ($Profile) {
    $file = Join-Path $repo "params/$Profile.example.json"
} else {
    $file = Join-Path (Get-VivantEnvironmentDirectory $env:AZURE_ENV_NAME) 'params.local.json'
}
Assert-VivantSchema $file (Join-Path $repo 'params/params.schema.json') 'deployment parameters'
$settings = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json -AsHashtable
Assert-VivantNetwork $settings.network
$config = Join-Path $repo 'infra/config'
$selected = Join-Path $config ([IO.Path]::GetFileName($settings.configFile))
Assert-VivantSchema $selected (Join-Path $config 'options.schema.json') 'environment options'
foreach ($service in 'container-apps', 'container-registry', 'postgresql', 'search') {
    Assert-VivantSchema (Join-Path $config "capacity/$service.json") (Join-Path $config 'capacity/capacity.schema.json') $service
}
if ($Profile) {
    if ($settings.environmentName -cne $Profile -or $settings.configFile -cne "../infra/config/$Profile.json") {
        throw 'Public example profile mismatch.'
    }
    Write-Output 'Public example, network and capacity definitions are valid.'
    return
}
if ($settings.environmentName -cne $env:AZURE_ENV_NAME) { throw 'AZURE_ENV_NAME mismatch.' }
if ($env:AZURE_SUBSCRIPTION_ID -and $settings.subscriptionId -ne $env:AZURE_SUBSCRIPTION_ID) { throw 'AZURE_SUBSCRIPTION_ID mismatch.' }
if ($env:AZURE_TENANT_ID -and $settings.tenantId -ne $env:AZURE_TENANT_ID) { throw 'AZURE_TENANT_ID mismatch.' }
if ($env:AZURE_LOCATION -and $settings.location -ne $env:AZURE_LOCATION) { throw 'AZURE_LOCATION mismatch.' }
$ids = @('subscriptionId', 'tenantId', 'adminGroupObjectId')
if ($settings.phase -ne 'foundation') {
    $ids += 'operatorObjectId', 'loginClientId'
    $ip = [Net.IPAddress]::None
    if (![Net.IPAddress]::TryParse($settings.allowedIPv4, [ref]$ip) -or $ip.ToString() -cne $settings.allowedIPv4) {
        throw 'A canonical IPv4 address is required.'
    }
    if ([string]::IsNullOrWhiteSpace($env:VIVANT_LOGIN_CLIENT_SECRET)) { throw 'Supply VIVANT_LOGIN_CLIENT_SECRET for the application.' }
    if ($settings.gatewayOrigin -and [string]::IsNullOrWhiteSpace($env:VIVANT_APIM_KEY_MAIN)) {
        throw 'Supply VIVANT_APIM_KEY_MAIN for the model gateway.'
    }
}
foreach ($field in $ids) {
    if ([guid]$settings[$field] -eq [guid]::Empty) { throw "Replace the sample $field before provisioning." }
}
if ($settings.installationId -like 'example-*' -or $settings.adminGroupName -like 'example-*') {
    throw 'Replace the sample installationId and adminGroupName before provisioning.'
}
Write-Output 'Deployment parameters, network and capacity definitions are valid.'
