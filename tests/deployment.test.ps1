#Requires -Version 7.4
# Exercise the same azd hook without reading or changing any real deployment input.
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot
$temp = [IO.Directory]::CreateTempSubdirectory('vivant-params-').FullName
$variables = 'AZURE_ENV_NAME', 'AZURE_SUBSCRIPTION_ID', 'AZURE_TENANT_ID', 'AZURE_LOCATION', 'VIVANT_LOGIN_CLIENT_SECRET', 'VIVANT_APIM_KEY_MAIN'
$previous = @{}
$variables += 'VIVANT_KNOWLEDGE_SYNC_JOB'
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
    $sync = Join-Path $temp 'scripts/deployment/start-knowledge-sync.ps1'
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
    & $sync -RunCommand { throw 'No Azure operations during foundation.' }
    $capacityFile = Join-Path $temp 'infra/config/capacity/search.json'
    $capacity = Get-Content -LiteralPath $capacityFile -Raw | ConvertFrom-Json -AsHashtable
    $capacity.common.searchSku = 'free'
    $capacity | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $capacityFile
    Assert-Rejected { & $validate } 'Invalid search*'
    Copy-Item -LiteralPath (Join-Path $repo 'infra/config/capacity/search.json') -Destination $capacityFile -Force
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
    $env:VIVANT_KNOWLEDGE_SYNC_JOB = 'k-wrong-abcdefghijklm'
    Assert-Rejected { & $sync -RunCommand { throw 'Wrong target' } } 'Missing or mismatched*'
    $env:VIVANT_KNOWLEDGE_SYNC_JOB = 'k-qa1appone-abcdefghijklm'
    $history = [Collections.Generic.List[string]]::new()
    $fixture = @{ ready = 'new'; image = 'example.invalid/vivant@' + $sample.imageDigest; status = 'Succeeded' }
    $mockCli = {
        param([string[]]$Arguments)
        $command = $Arguments -join ' '
        $history.Add($command)
        if ($command -notlike "*--subscription $($sample.subscriptionId) --resource-group rg-qa1-app-one-svc*") {
            throw 'Wrong scope.'
        }
        if ($command.StartsWith('show --name qa1-app-one-abcdefghijklm ')) {
            return @{ latest = 'new'; ready = $fixture.ready; state = $fixture.state ?? 'Succeeded'; image = $fixture.image }
        }
        if (!$command.EndsWith('--name ' + $env:VIVANT_KNOWLEDGE_SYNC_JOB)) { throw 'Wrong job.' }
        if ($command.StartsWith('job show ')) {
            return @{ name = 'knowledge-sync'; command = @('node'); args = @('server/knowledgeIndexCli.ts','--sync'); image = $fixture.jobImage ?? $fixture.image }
        }
        if ($command.StartsWith('job start ')) { return $env:VIVANT_KNOWLEDGE_SYNC_JOB + '-abc123' }
        if ($command.StartsWith('job execution show --job-execution-name k-qa1appone-abcdefghijklm-abc123 ')) {
            return $fixture.status
        }
        throw 'Unexpected command.'
    }
    & $sync -RunCommand $mockCli
    if ($history.Count -ne 4) { throw 'Expected one initial synchronization.' }
    $fixture.state = 'Failed'
    Assert-Rejected { & $sync -RunCommand $mockCli } 'The application deployment*'
    $fixture.state = 'Succeeded'
    $fixture.jobImage = 'different'
    Assert-Rejected { & $sync -RunCommand $mockCli } 'The synchronization job*'
    if ($history.Count -ne 7) { throw 'Unexpected job submission.' }
    $fixture.jobImage = $fixture.image
    $fixture.status = 'Failed'
    Assert-Rejected { & $sync -RunCommand $mockCli } 'Initial Foundry IQ synchronization failed*'
    $sample.phase = 'access'
    Save-TestParameters
    & $validate
    $fixture.status = 'Succeeded'
    & $sync -RunCommand $mockCli
    if ($history.Count -ne 15) { throw 'Expected access refresh and no retries.' }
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
    $commission = $sample.hayatoBinding.Clone()
    $commission.employeeId = [guid]::NewGuid().ToString()
    $commission.objectId = [guid]::NewGuid().ToString()
    $commission.name = 'va-' + $commission.employeeId.Replace('-', '')
    $commission.kind = 'worker'
    $commission.scope = 'report'
    $commission.role = '集計'
    $trial = $commission.Clone()
    $trial.employeeId = [guid]::NewGuid().ToString()
    $trial.objectId = [guid]::NewGuid().ToString()
    $trial.name = 'va-' + $trial.employeeId.Replace('-', '')
    $trial.kind = 'trial'
    $trial.scope = 'trial'
    $trial.role = 'trial-1'
    $sample.workerBindings = @($commission, $trial)
    Save-TestParameters
    & $validate
    # Synthetic policy inputs. No remote operations, tokens or real IDs.
    $sample.knowledgeRetrieval = @{
        mode = 'required'; organization = 'demo'; source = 'decisions'; binding = 'a' * 64
        scopes = @('report'); consultation = $true; workflow = $true
        index = 'vivant-decisions'; allow = @(1, 2)
    }
    $sample.enterpriseKnowledgeRetrieval = @{
        mode = 'required'; organization = 'demo'; source = 'rules'; binding = 'a' * 64
        scopes = @('report'); consultation = $true; workflow = $false
        knowledgeBase = 'company-rules'; terms = @('report')
    }
    $integration = @{
        id = 'lookup'; name = 'lookup'; harness = 'standard'; mode = 'delegated'; authentication = 'entra'
        objectId = [guid]::NewGuid().ToString(); appId = [guid]::NewGuid().ToString()
        connectionUrl = 'https://example.00.environment.api.powerplatform.com/copilotstudio/dataverse-backed/authenticated/bots/demo/conversations?api-version=2022-03-01-preview'
    }
    $sample.copilotStudioBindings = @($integration)
    $sample.copilotStudioBlueprintId = [guid]::NewGuid().ToString()
    $sample.powerPlatformAppId = [guid]::NewGuid().ToString()
    Save-TestParameters
    Assert-Rejected { & $validate } 'Invalid deployment parameters*'
    $sample.copilotStudioClientId = [guid]::NewGuid().ToString()
    Save-TestParameters
    & $validate
    $integration.mode = 's2s'
    Save-TestParameters
    Assert-Rejected { & $validate } 'Invalid deployment parameters*'
    $integration.authentication = 'none'
    $integration.harness = 'copilot'
    Save-TestParameters
    & $validate
    $sample.knowledgeRetrieval.allow = @(1, 1)
    Save-TestParameters
    Assert-Rejected { & $validate } 'Invalid deployment parameters*'
    # The Azure service and organization come from the installation. The
    # restricted policy must be complete and cannot override its destination.
    $sample.knowledgeRetrieval = @{ mode = 'off' }
    Save-TestParameters
    & $validate
    & $sync -RunCommand { throw 'The disabled policy must not submit an execution.' }
    $policy = @{ mode = 'required'; scopes = @('report'); allow = @(1, 2147483647); consultation = $false; workflow = $true }
    $sample.knowledgeRetrieval = $policy
    Save-TestParameters
    & $validate
    $sample.knowledgeRetrieval = $policy.Clone()
    $sample.knowledgeRetrieval.allow = @()
    Save-TestParameters
    & $validate
    foreach ($key in $policy.Keys) {
        $sample.knowledgeRetrieval = $policy.Clone()
        $sample.knowledgeRetrieval.Remove($key)
        Save-TestParameters
        Assert-Rejected { & $validate } 'Invalid deployment parameters*'
    }
    foreach ($change in @(
        @{ mode = 'off' }
        @{ mode = 'other' }
        @{ index = 'other' }
        @{ organization = 'other' }
        @{ endpoint = 'https://test.example.org' }
        @{ consultation = 'true' }
        @{ workflow = 1 }
        @{ allow = @(0) }
        @{ allow = @(2147483648) }
        @{ allow = @(1, 1) }
        @{ allow = @(1..1001) }
        @{ scopes = @() }
        @{ scopes = @('a','a') }
        @{ scopes = @('x' * 129) }
        @{ scopes = @('invalid name') }
        @{ scopes = @(1..101 | ForEach-Object { "job-$_" }) }
    )) {
        $sample.knowledgeRetrieval = $policy.Clone()
        foreach ($key in $change.Keys) { $sample.knowledgeRetrieval[$key] = $change[$key] }
        Save-TestParameters
        Assert-Rejected { & $validate } 'Invalid deployment parameters*'
    }
    foreach ($key in 'copilotStudioClientId', 'copilotStudioBindings', 'copilotStudioBlueprintId', 'powerPlatformAppId', 'knowledgeRetrieval', 'enterpriseKnowledgeRetrieval') {
        $sample.Remove($key)
    }
    foreach ($wrong in @(
        @{ kind = 'worker'; scope = 'trial' }
        @{ kind = 'worker'; scope = 'platform' }
        @{ kind = 'trial'; scope = 'report' }
        @{ role = 'trial-0' }
        @{ role = 'trial-10000' }
        @{ revision = 2 }
        @{ kind = 'unknown' }
    )) {
        $invalid = $trial.Clone()
        foreach ($key in $wrong.Keys) { $invalid[$key] = $wrong[$key] }
        $sample.workerBindings = @($invalid)
        Save-TestParameters
        Assert-Rejected { & $validate } 'Invalid deployment parameters*'
    }
    $sample.workerBindings = @()
    $sample.specialistBindings = @($commission)
    Save-TestParameters
    Assert-Rejected { & $validate } 'Invalid deployment parameters*'
    $sample.specialistBindings = @()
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
