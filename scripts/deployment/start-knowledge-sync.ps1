#Requires -Version 7.4
# azd postprovision. Tests replace the Azure CLI call with an in-memory fixture.
param([scriptblock]$RunCommand = {
    param([string[]]$Arguments)
    $result = & az containerapp @Arguments --only-show-errors --output json 2>$null
    if ($LASTEXITCODE -ne 0 -or !$result) { throw 'Cannot confirm the Azure Container Apps operation. Check the deployment and job history.' }
    return ($result -join [Environment]::NewLine) | ConvertFrom-Json -ErrorAction Stop
})
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'local-environment.ps1')
$file = Join-Path (Get-VivantEnvironmentDirectory $env:AZURE_ENV_NAME) 'params.local.json'
$settings = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json -AsHashtable
if ($settings.phase -eq 'foundation' -or $settings.knowledgeRetrieval.mode -ceq 'off') { return }

# Only accept the job emitted by the current deployment. Never take a URL or
# an arbitrary CLI command from the environment or the stored parameters.
$prefix = "$($settings.environmentName)-$($settings.productName)"
$job = $env:VIVANT_KNOWLEDGE_SYNC_JOB
$expected = 'k-' + $prefix.Replace('-', '') + '-'
if ($settings.phase -cnotin 'application', 'access' -or
    $settings.environmentName -cne $env:AZURE_ENV_NAME -or
    $settings.productName -cnotmatch '^[a-z][a-z0-9]*(?:-[a-z0-9]+)*\z' -or
    $settings.imageDigest -cnotmatch '^sha256:[0-9a-f]{64}\z' -or
    $settings.subscriptionId -ne ([guid]$settings.subscriptionId).ToString() -or
    ($env:AZURE_SUBSCRIPTION_ID -and $env:AZURE_SUBSCRIPTION_ID -ne $settings.subscriptionId) -or
    !$job -or $job -cnotmatch ('^' + [regex]::Escape($expected) + '([a-z0-9]{13})\z')) {
    throw 'Missing or mismatched VIVANT knowledge job output. Verify the selected azd environment.'
}
$app = $prefix + '-' + $job.Substring($expected.Length)
$scope = @('--subscription', $settings.subscriptionId, '--resource-group', "rg-$prefix-svc")
$target = $scope + @('--name', $job)

# Require the current ready revision. At scale zero the job also checks and
# initializes the PostgreSQL ledger before it can touch the index.
$deadline = [DateTime]::UtcNow.AddMinutes(5)
do {
    $revision = & $RunCommand (@('show', '--name', $app, '--query',
        '{latest:properties.latestRevisionName,ready:properties.latestReadyRevisionName,state:properties.provisioningState,image:properties.template.containers[0].image}') + $scope)
    if ($revision.state -in 'Failed', 'Canceled' -or !$revision.image -or
        !$revision.image.EndsWith('/vivant@' + $settings.imageDigest, [StringComparison]::Ordinal)) {
        throw 'The application deployment or image digest does not match. No knowledge job was started.'
    }
    if ($revision.state -eq 'Succeeded' -and $revision.latest -and $revision.latest -ceq $revision.ready) { break }
    if ([DateTime]::UtcNow -ge $deadline) { throw 'Timed out waiting for the new VIVANT revision and ledger to be ready.' }
    Start-Sleep -Seconds 10
} while ($true)

$container = & $RunCommand (@('job', 'show', '--query',
    'properties.template.containers[0].{name:name,image:image,command:command,args:args}') + $target)
if ($container.name -cne 'knowledge-sync' -or $container.image -cne $revision.image -or
    $container.command.Count -ne 1 -or $container.command[0] -cne 'node' -or
    $container.args.Count -ne 2 -or $container.args[0] -cne 'server/knowledgeIndexCli.ts' -or $container.args[1] -cne '--sync') {
    throw 'The synchronization job does not match the deployed application.'
}

# Start once, then track that execution by name. A scheduled run may also
# appear in the history. Never treat a different execution as confirmation.
$execution = & $RunCommand (@('job', 'start', '--query', 'name') + $target)
if (!$execution -or $execution -cnotmatch ('^' + [regex]::Escape($job) + '-[a-z0-9-]+\z')) {
    throw 'Cannot confirm the started knowledge job. Check its history before restarting.'
}
$deadline = [DateTime]::UtcNow.AddMinutes(18)
do {
    $state = & $RunCommand (@('job', 'execution', 'show', '--job-execution-name', $execution,
        '--query', 'properties.status') + $target)
    if ($state -eq 'Succeeded') {
        Write-Output 'Initial Foundry IQ synchronization completed.'
        return
    }
    if ($state -in 'Failed', 'Stopped', 'Degraded', 'Canceled' -or [DateTime]::UtcNow -ge $deadline) {
        throw 'Initial Foundry IQ synchronization failed or timed out. Check the job history, RBAC, private DNS and database initialization.'
    }
    Start-Sleep -Seconds 10
} while ($true)
