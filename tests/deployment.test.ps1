#Requires -Version 7.4
# Exercise the same azd hook without reading or changing any real deployment input.
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot
$temp = [IO.Directory]::CreateTempSubdirectory('vivant-params-').FullName
$variables = 'AZURE_ENV_NAME', 'AZURE_SUBSCRIPTION_ID', 'AZURE_TENANT_ID', 'AZURE_LOCATION', 'VIVANT_LOGIN_CLIENT_SECRET', 'VIVANT_APIM_KEY_MAIN'
$previous = @{}
foreach ($key in $variables) {
    $previous[$key] = [Environment]::GetEnvironmentVariable($key)
    [Environment]::SetEnvironmentVariable($key, $null)
}
function Assert-Rejected([scriptblock]$Action, [string]$Reason) {
    try { & $Action | Out-Null } catch {
        if ($_.Exception.Message -like $Reason) { return }
        throw
    }
    throw "Expected rejection for $Reason"
}
try {
    foreach ($folder in 'params', 'scripts/deployment', 'infra/config') {
        $target = Join-Path $temp $folder
        [void][IO.Directory]::CreateDirectory((Split-Path $target))
        Copy-Item -LiteralPath (Join-Path $repo $folder) -Destination $target -Recurse
    }
    $prepare = Join-Path $temp 'scripts/deployment/prepare-local-environment.ps1'
    $validate = Join-Path $temp 'scripts/deployment/validate-params.ps1'
    foreach ($profileName in 'dev', 'stg', 'prod') { & $validate -Profile $profileName }
    Assert-Rejected { & $prepare -EnvironmentName '../dev' -Profile dev } 'Use a valid*'
    $env:AZURE_ENV_NAME = 'qa1'
    & $prepare -Profile stg
    $file = Join-Path $temp '.local/qa1/params.local.json'
    foreach ($folder in 'secrets', 'state', 'generated', 'evidence') {
        if (!(Test-Path -LiteralPath (Join-Path $temp ".local/qa1/$folder") -PathType Container)) { throw 'Missing folder' }
    }
    Assert-Rejected { & $validate } 'Replace the sample*'
    $sample = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json -AsHashtable
    if ($sample.environmentName -cne 'qa1' -or $sample.configFile -cne '../infra/config/stg.json') { throw 'Profile mismatch' }
    $sample.subscriptionId = [guid]::NewGuid().ToString()
    $sample.tenantId = [guid]::NewGuid().ToString()
    $sample.adminGroupObjectId = [guid]::NewGuid().ToString()
    $sample.adminGroupName = 'synthetic-database-group'
    $sample.installationId = 'synthetic'
    $sample.productName = 'app-one'
    function Save-TestParameters { $sample | ConvertTo-Json -Depth 32 | Set-Content -LiteralPath $file }
    Save-TestParameters
    $digest = (Get-FileHash -LiteralPath $file).Hash
    & $prepare -Profile prod
    if ((Get-FileHash -LiteralPath $file).Hash -ne $digest) { throw 'Existing input overwritten' }
    & $validate
    $env:AZURE_SUBSCRIPTION_ID = [guid]::NewGuid().ToString()
    Assert-Rejected { & $validate } 'AZURE_SUBSCRIPTION_ID mismatch*'
    $env:AZURE_SUBSCRIPTION_ID = $sample.subscriptionId
    $sample.network.subnetPrefixes.endpoints = $sample.network.subnetPrefixes.postgres
    Save-TestParameters
    Assert-Rejected { & $validate } '*overlap*'
    $sample.network.subnetPrefixes.endpoints = '192.0.2.0/24'
    Save-TestParameters
    Assert-Rejected { & $validate } '*inside the VNet*'
    $sample.network.subnetPrefixes.endpoints = '192.0.2.1/24'
    Save-TestParameters
    Assert-Rejected { & $validate } '*IPv4 network*'
    $sample.network = (Get-Content -LiteralPath (Join-Path $temp 'params/stg.example.json') -Raw | ConvertFrom-Json -AsHashtable).network
    $sample.scheduledJobMinutes = 1
    Save-TestParameters
    Assert-Rejected { & $validate } 'Invalid deployment parameters*'
    $sample.scheduledJobMinutes = 0
    $sample.phase = 'application'
    Save-TestParameters
    Assert-Rejected { & $validate } 'Invalid deployment parameters*'
    $sample.imageDigest = 'sha256:' + ('1' * 64)
    $sample.loginClientId = [guid]::NewGuid().ToString()
    $sample.operatorObjectId = [guid]::NewGuid().ToString()
    $sample.allowedIPv4 = '192.0.2.10'
    Save-TestParameters
    Assert-Rejected { & $validate } 'Supply VIVANT_LOGIN_CLIENT_SECRET*'
    $env:VIVANT_LOGIN_CLIENT_SECRET = [guid]::NewGuid().ToString()
    & $validate
    $sample.phase = 'access'
    Save-TestParameters
    & $validate
    $sample.scheduledJobMinutes = 7
    Save-TestParameters
    Assert-Rejected { & $validate } 'Invalid deployment parameters*'
    $sample.scheduledJobMinutes = 5
    $sample.gatewayOrigin = 'https://gateway.example.invalid'
    Save-TestParameters
    Assert-Rejected { & $validate } 'Supply VIVANT_APIM_KEY_MAIN*'
    $env:VIVANT_APIM_KEY_MAIN = [guid]::NewGuid().ToString('N')
    & $validate
    foreach ($value in 'http://gateway.example.invalid', 'https://gateway.example.invalid/', 'https://gateway.example.invalid:443', 'https://gateway.example.invalid?url=x', 'https://xn--gateway.example.invalid') {
        $sample.gatewayOrigin = $value
        Save-TestParameters
        Assert-Rejected { & $validate } 'Invalid deployment parameters*'
    }
    # Existing installations may have neither setting.
    $sample.Remove('gatewayOrigin')
    $sample.Remove('scheduledJobMinutes')
    Save-TestParameters
    & $validate
    $sample.hayatoBinding = @{
        employeeId = [guid]::NewGuid().ToString()
        objectId = [guid]::NewGuid().ToString()
        tenantId = $sample.tenantId
        name = 'va-' + [guid]::NewGuid().ToString('N')
        endpoint = 'https://project.example.invalid'
        imageDigest = $sample.imageDigest
        revision = 1
        version = '1'
    }
    Save-TestParameters
    Assert-Rejected { & $validate } 'Invalid deployment parameters*'
    $sample.gatewayOrigin = 'https://gateway.example.invalid'
    Save-TestParameters
    & $validate
    $sample.modelProfile = @{ text = @{ resource = 'example'; deployment = 'example' } }
    Save-TestParameters
    Assert-Rejected { & $validate } 'Invalid deployment parameters*'
    $sample.modelProfile = @{}
    $sample.unexpected = 'invalid'
    Save-TestParameters
    Assert-Rejected { & $validate } 'Invalid deployment parameters*'
    Write-Output 'Local setup and deployment guard tests passed.'
} finally {
    foreach ($key in $variables) { [Environment]::SetEnvironmentVariable($key, $previous[$key]) }
    $absolute = (Resolve-Path -LiteralPath $temp).Path
    if ((Split-Path $absolute) -eq [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath()) -and
        (Split-Path $absolute -Leaf) -like 'vivant-params-*' -and $absolute -eq $temp) {
        [IO.Directory]::Delete($absolute, $true)
    }
}
