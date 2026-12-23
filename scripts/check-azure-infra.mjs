import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { accessSync, constants, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { hostedPosts } from '../server/headquarters.ts'
import { definitions } from '../server/modelCatalog.ts'
const cwd = fileURLToPath(new URL('../infra/', import.meta.url))
const files = readdirSync(cwd, { recursive: true }).filter(name => name.endsWith('.bicep')).sort()
const profiles = ['dev', 'stg', 'prod']
const readJson = file => JSON.parse(readFileSync(join(cwd, file), 'utf8'))
function findBicep() {
  const name = process.platform === 'win32' ? 'bicep.exe' : 'bicep'
  const candidates = process.env.BICEP_BIN
    ? [resolve(process.env.BICEP_BIN)]
    : [...(process.env.PATH || '').split(delimiter).filter(Boolean), join(homedir(), '.azure', 'bin')]
        .map(dir => resolve(dir, name))
  for (const path of candidates) {
    try {
      accessSync(path, constants.X_OK)
      if (statSync(path).isFile()) return path
    } catch {
      // Continue looking for an executable.
    }
  }
  throw new Error('Bicep CLI が見つかりません。BICEP_BIN に実行ファイルのパスを指定してください。')
}

function compile() {
  const executable = findBicep()
  // The standalone .NET bundle may need a writable extraction directory.
  const scratch = mkdtempSync(join(tmpdir(), 'vivant-bicep-'))
  const env = { ...process.env, DOTNET_BUNDLE_EXTRACT_BASE_DIR: scratch, VIVANT_LOGIN_CLIENT_SECRET: 'fixture-only' }
  function run(...args) {
    const { status, error, stdout } = spawnSync(executable, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'inherit'],
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    })
    if (error) throw error
    if (status !== 0) throw new Error('Bicep の検査に失敗しました。 ' + args.join(' '))
    return stdout
  }
  try {
    env.VIVANT_APIM_KEY_MAIN = crypto.randomUUID().replaceAll('-', '')
    for (const file of files) run('lint', '--no-restore', file)
    const main = JSON.parse(run('build', '--no-restore', 'main.bicep', '--stdout'))
    // Compile the real bridge against isolated fixtures. Never read a developer's .local directory.
    const work = join(scratch, 'infra')
    for (const item of ['main.bicep', 'main.bicepparam', 'config', 'modules']) {
      cpSync(join(cwd, item), join(work, item), { recursive: true })
    }
    function checkBridge(input) {
      const dir = join(scratch, '.local', input.environmentName)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'params.local.json'), JSON.stringify(input))
      env.AZURE_ENV_NAME = input.environmentName
      const result = JSON.parse(run('build-params', '--no-restore', join(work, 'main.bicepparam'), '--stdout'))
      const { parameters } = JSON.parse(result.parametersJson)
      assert.deepEqual(parameters.configuration.value, input)
      assert.equal(
        parameters.gatewayKey.value,
        input.phase !== 'foundation' && input.gatewayOrigin ? env.VIVANT_APIM_KEY_MAIN : '',
      )
      assert.equal(parameters.loginClientSecret.value, input.phase === 'foundation' ? '' : 'fixture-only')
    }
    for (const profile of profiles) {
      const example = readJson(`../params/${profile}.example.json`)
      assert.equal(example.environmentName, profile)
      assert.equal(example.configFile, `../infra/config/${profile}.json`)
      assert.equal(example.phase, 'foundation')
      assert.deepEqual(example.modelProfile, {})
      assert.deepEqual(example.hayatoBinding, {})
      assert.deepEqual(example.specialistBindings, [])
      checkBridge(example)
    }
    // A separate installation may use a different environment name and sizing profile.
    checkBridge({
      ...readJson('../params/stg.example.json'),
      phase: 'application',
      environmentName: 'qa1',
      scheduledJobMinutes: 5,
      gatewayOrigin: 'https://gateway.example.invalid',
      productName: 'vi-vant',
      imageDigest: 'sha256:' + 'a'.repeat(64),
      loginClientId: '11111111-1111-4111-8111-111111111111',
      operatorObjectId: '22222222-2222-4222-8222-222222222222',
      allowedIPv4: '192.0.2.1',
    })
    const legacy = readJson('../params/dev.example.json')
    delete legacy.scheduledJobMinutes
    delete legacy.gatewayOrigin
    checkBridge(legacy)
    return main
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

// Compare deployed resource types, including multiplicity, to the prototype.
// New infrastructure and model deployments require a deliberate review here.
const inventory = {
  network: ['Microsoft.Network/virtualNetworks'],
  foundry: [
    'Microsoft.CognitiveServices/accounts',
    'Microsoft.CognitiveServices/accounts/projects',
    'Microsoft.Network/privateEndpoints',
    'Microsoft.Network/privateEndpoints/privateDnsZoneGroups',
    'Microsoft.Network/privateDnsZones',
    'Microsoft.Network/privateDnsZones/virtualNetworkLinks',
  ],
  postgres: [
    'Microsoft.DBforPostgreSQL/flexibleServers',
    'Microsoft.DBforPostgreSQL/flexibleServers/administrators',
    'Microsoft.DBforPostgreSQL/flexibleServers/databases',
    'Microsoft.Network/privateDnsZones',
    'Microsoft.Network/privateDnsZones/virtualNetworkLinks',
  ],
  runtime: [
    'Microsoft.App/managedEnvironments',
    'Microsoft.ManagedIdentity/userAssignedIdentities',
    'Microsoft.ContainerRegistry/registries',
    'Microsoft.Authorization/roleAssignments',
    'Microsoft.Authorization/roleAssignments',
  ],
  knowledge: [
    'Microsoft.Search/searchServices',
    'Microsoft.Network/privateEndpoints',
    'Microsoft.Network/privateEndpoints/privateDnsZoneGroups',
    'Microsoft.Network/privateDnsZones',
    'Microsoft.Network/privateDnsZones/virtualNetworkLinks',
    'Microsoft.ManagedIdentity/userAssignedIdentities',
    'Microsoft.Authorization/roleAssignments',
    'Microsoft.Authorization/roleAssignments',
    'Microsoft.Authorization/roleAssignments',
    'Microsoft.Authorization/roleAssignments',
  ],
  application: [
    'Microsoft.CognitiveServices/accounts/projects/agents', // Scope only, must remain existing.
    'Microsoft.Authorization/roleAssignments',
    'Microsoft.App/containerApps',
    'Microsoft.App/jobs',
    'Microsoft.App/jobs',
    'Microsoft.App/containerApps/authConfigs',
  ],
}

function inputFields(template) {
  return template.definitions.DeploymentConfiguration?.properties ?? template.parameters
}

function checkConfiguration(main) {
  const schema = readJson('../params/params.schema.json')
  const fields = inputFields(main)
  assert.equal(main.definitions.DeploymentConfiguration.additionalProperties, false)
  assert.deepEqual(Object.keys(schema.properties).sort(), Object.keys(fields).sort())
  assert.deepEqual(Object.keys(main.parameters).sort(), [
    'configuration',
    'gatewayKey',
    'loginClientSecret',
  ])
  assert.deepEqual(
    main.definitions.ScheduleInterval.allowedValues.toSorted(),
    schema.properties.scheduledJobMinutes.enum.toSorted(),
  )
  assert.deepEqual(main.definitions.ConfigFile.allowedValues.toSorted(), schema.properties.configFile.enum.toSorted())
  assert.equal(main.variables.sizing, "[variables('capacity')[parameters('configuration').configFile]]")
  assert.match(main.variables.capacity, /union.*common.*profiles.*common.*profiles.*common.*profiles/)
  const sources = {
    'container-apps': ['appResources', 'appScale'],
    'container-registry': ['registrySku'],
    search: ['searchSku', 'searchReplicas'],
    postgresql: ['postgresSku', 'postgresTier', 'postgresStorageSizeGB', 'postgresBackupRetentionDays'],
  }
  for (const env of profiles) {
    const { capacityProfile } = readJson(`config/${env}.json`)
    assert.ok(profiles.includes(capacityProfile))
    const sizes = {}
    for (const [kind, keys] of Object.entries(sources)) {
      const service = readJson(`config/capacity/${kind}.json`)
      const settings = { ...service.common, ...service.profiles[capacityProfile] }
      assert.deepEqual(Object.keys(settings).sort(), keys.toSorted())
      Object.assign(sizes, settings)
    }
    assert.equal(sizes.appScale.maxReplicas, 1)
    assert.ok([0, 1].includes(sizes.appScale.minReplicas))
    assert.ok(sizes.appResources.cpu > 0 && sizes.appResources.cpu <= 4 && Number.isInteger(sizes.appResources.cpu * 4))
    assert.equal(sizes.appResources.memory, `${2 * sizes.appResources.cpu}Gi`)
    assert.ok(sizes.postgresStorageSizeGB >= 32)
    assert.ok(['basic', 'standard'].includes(sizes.searchSku))
    assert.ok([1, 2, 3].includes(sizes.searchReplicas))
    assert.ok(sizes.postgresBackupRetentionDays >= 7 && sizes.postgresBackupRetentionDays <= 35)
    assert.ok(['Basic', 'Standard', 'Premium'].includes(sizes.registrySku))
  }
  const args = {
    postgres: { skuName: 'postgresSku', skuTier: 'postgresTier', storageSizeGB: 'postgresStorageSizeGB', backupRetentionDays: 'postgresBackupRetentionDays' },
    runtime: { registrySku: 'registrySku' },
    knowledge: { searchSku: 'searchSku', searchReplicas: 'searchReplicas' },
    application: { appResources: 'appResources', appScale: 'appScale' },
  }
  for (const [module, fields] of Object.entries(args)) {
    for (const [key, source] of Object.entries(fields)) {
      assert.equal(main.resources[module].properties.parameters[key].value, `[variables('sizing').${source}]`)
    }
  }
}

function checkModules(main) {
  const { vivant, ...deployments } = main.resources
  assert.equal(vivant.type, 'Microsoft.Resources/resourceGroups')
  assert.ok(vivant['@options'].onlyIfNotExists)
  assert.equal(vivant.name, "[format('rg-{0}-svc', variables('prefix'))]")
  assert.match(main.variables.prefix, /targetMatches.*fail.*bindingsMatch.*fail.*environmentName.*productName/)
  assert.match(main.variables.targetMatches, /subscriptionId.*subscription\(\).*tenantId.*tenant\(\)/)
  assert.match(main.variables.suffix, /uniqueString.*prefix.*location.*installationId/)
  assert.equal(main.resources.network.properties.parameters.config.value, "[parameters('configuration').network]")
  assert.deepEqual(Object.keys(deployments).sort(), Object.keys(inventory).sort())
  const modules = {}
  for (const [key, deployment] of Object.entries(deployments)) {
    assert.equal(deployment.type, 'Microsoft.Resources/deployments')
    assert.equal(deployment.resourceGroup, vivant.name)
    assert.equal(deployment.properties.parameters.prefix.value, "[variables('prefix')]")
    assert.equal(deployment.properties.parameters.suffix.value, "[variables('suffix')]")
    assert.equal(deployment.properties.mode, 'Incremental')
    const template = deployment.properties.template
    const resources = Object.values(template.resources)
    assert.deepEqual(resources.map(r => r.type).sort(), inventory[key].toSorted(), key)
    for (const [name, resource] of Object.entries(template.resources)) {
      assert.ok(!resource.resources)
      if (resource.copy && !resource.type.startsWith('Microsoft.Network/privateDnsZones')) {
        // Each verified employee gets just one scoped consumer grant.
        assert.ok(key === 'application' && ['employee', 'invokeEmployee'].includes(name))
        assert.deepEqual(resource.copy, { name, count: "[length(variables('approvedAgents'))]" })
      }
    }
    modules[key] = template
  }
  for (const template of [main, ...Object.values(modules)]) {
    assert.ok(
      !/loginClientSecret|gatewayKey|listKeys\(|listSecrets\(/i.test(JSON.stringify(template.outputs)),
    )
  }
  return modules
}

function checkData({ network, foundry, postgres }) {
  const subnets = network.resources.vnet.properties.subnets
  assert.deepEqual(subnets.map(s => s.properties.addressPrefix),
    ['agents', 'containers', 'postgres', 'endpoints'].map(key => `[parameters('config').subnetPrefixes.${key}]`))
  assert.deepEqual(subnets.flatMap(s => s.properties.delegations ?? []).map(d => d.properties.serviceName).sort(), [
    'Microsoft.App/environments', 'Microsoft.App/environments', 'Microsoft.DBforPostgreSQL/flexibleServers',
  ])
  const account = foundry.resources.account.properties
  assert.equal(foundry.variables.projectName, "[format('prj-{0}', parameters('prefix'))]")
  assert.match(foundry.variables.accountName, /fd-\{0\}-\{1\}.*prefix.*suffix/)
  assert.equal(account.allowProjectManagement, true)
  assert.equal(account.publicNetworkAccess, 'Disabled')
  assert.equal(account.disableLocalAuth, true)
  assert.deepEqual(account.networkInjections, [
    { scenario: 'agent', subnetArmId: "[parameters('agentSubnetId')]", useMicrosoftManagedNetwork: false },
  ])
  const endpoint = foundry.resources.endpoint.properties
  assert.equal(endpoint.subnet.id, "[parameters('endpointSubnetId')]")
  assert.deepEqual(endpoint.privateLinkServiceConnections[0].properties.groupIds, ['account'])
  assert.equal(new Set(foundry.variables.zoneNames).size, 3)
  const { server, admin } = postgres.resources
  assert.deepEqual(server.sku, { name: "[parameters('skuName')]", tier: "[parameters('skuTier')]" })
  assert.equal(server.properties.storage.storageSizeGB, "[parameters('storageSizeGB')]")
  assert.equal(server.properties.backup.backupRetentionDays, "[parameters('backupRetentionDays')]")
  assert.equal(server.properties.highAvailability.mode, 'Disabled')
  assert.equal(server.properties.network.publicNetworkAccess, 'Disabled')
  assert.equal(server.properties.network.delegatedSubnetResourceId, "[parameters('dbSubnetId')]")
  assert.ok(server.properties.network.privateDnsZoneArmResourceId)
  assert.equal(server.properties.authConfig.activeDirectoryAuth, 'Enabled')
  assert.equal(server.properties.authConfig.passwordAuth, 'Disabled')
  assert.equal(admin.properties.principalType, 'Group')
}

function checkRuntime({ runtime, application }) {
  const { apps, registry, appPull, foundryPull } = runtime.resources
  assert.deepEqual(apps.properties.workloadProfiles, [{ name: 'Consumption', workloadProfileType: 'Consumption' }])
  assert.equal(apps.properties.appLogsConfiguration.destination, 'none')
  assert.equal(registry.sku.name, "[parameters('registrySku')]")
  assert.equal(registry.properties.adminUserEnabled, false)
  assert.equal(registry.properties.anonymousPullEnabled, false)
  assert.equal(registry.properties.roleAssignmentMode, 'LegacyRegistryPermissions')
  assert.equal(registry.properties.policies.azureADAuthenticationAsArmPolicy.status, 'enabled')
  assert.equal(foundryPull.properties.principalId, "[parameters('projectPrincipalId')]")
  assert.match(runtime.variables.acrPullRoleId, /7f951dda-4ed3-4680-a7ca-43fe172d538d/)
  for (const role of [appPull, foundryPull]) {
    assert.match(role.scope, /Microsoft\.ContainerRegistry\/registries/)
    assert.equal(role.properties.roleDefinitionId, "[variables('acrPullRoleId')]")
  }
  const { configuration, template, workloadProfileName } = application.resources.app.properties
  assert.equal(workloadProfileName, 'Consumption')
  assert.equal(configuration.activeRevisionsMode, 'Single')
  assert.equal(configuration.registries[0].identity, "[parameters('appIdentityId')]")
  assert.equal(template.scale, "[parameters('appScale')]")
  assert.deepEqual(application.definitions.SingleReplicaScale.properties.maxReplicas.allowedValues, [1])
  assert.equal(application.variables.projectName, "[format('prj-{0}', parameters('prefix'))]")
  assert.match(application.variables.name, /rg-\{0\}-svc.*format\('\{0\}-\{1\}', parameters\('prefix'\), parameters\('suffix'\)\)/)
  assert.match(registry.name, /acr.*replace\(parameters\('prefix'\), '-', ''\).*instance/)
  assert.equal(template.containers.length, 1)
  const [container] = template.containers
  assert.equal(container.resources, "[parameters('appResources')]")
  assert.equal(container.image, "[variables('image')]")
  assert.match(application.variables.image, /digest\(parameters\('imageDigest'\)\).*\/vivant@/)
  const functions = application.functions.find(fn => fn.namespace === '__bicep').members
  assert.match(functions.digest.output.value, /71.*sha256:.*only\(.*0123456789abcdef/)
  assert.match(functions.only.output.value, /filter.*contains.*substring/)
  assert.equal(container.env, "[variables('runtimeEnv')]")
  assert.equal(application.variables.settings.find((v) => v.name === 'VIVANT_AI_CONFIG')?.value, '')
}

function checkScheduledJob(main, { application }) {
  const { app, scheduler } = application.resources
  const { properties: job } = scheduler
  const { variables: vars } = application
  const params = main.resources.application.properties.parameters
  assert.equal(params.scheduledJobMinutes.value, "[variables('interval')]")
  assert.equal(application.parameters.scheduledJobMinutes.defaultValue, 0)
  assert.equal(vars.scheduled, "[not(equals(parameters('scheduledJobMinutes'), 0))]")
  assert.equal(job.environmentId, app.properties.environmentId)
  assert.deepEqual(scheduler.identity, app.identity)
  assert.match(job.configuration, /variables\('timer'\).*'replicaTimeout', 86400, 'replicaRetryLimit', 0/)
  assert.match(job.configuration, /'identity', parameters\('appIdentityId'\)/)
  assert.match(
    job.configuration,
    /'secrets', if\(variables\('scheduled'\), variables\('gatewaySecrets'\), createArray\(\)\)/,
  )
  assert.doesNotMatch(JSON.stringify(scheduler), /loginClientSecret|secretName|ingress/)
  assert.match(
    vars.timer,
    /if\(variables\('scheduled'\).*'Schedule'.*'scheduleTriggerConfig'.*'parallelism', 1, 'replicaCompletionCount', 1.*'Manual'/,
  )
  assert.ok(vars.timer.includes("format('*/{0} * * * *', parameters('scheduledJobMinutes'))"))
  const [worker] = job.template.containers
  assert.equal(worker.image, app.properties.template.containers[0].image)
  assert.deepEqual(worker.command, ['node'])
  assert.equal(
    worker.args,
    "[if(variables('scheduled'), createArray('server/main.ts', '--scheduled'), createArray('--version'))]",
  )
  assert.equal(worker.env, "[if(variables('scheduled'), variables('runtimeEnv'), createArray())]")
  assert.equal(params.gatewayKey.value, "[parameters('gatewayKey')]")
  assert.equal(params.gatewayOrigin.value, "[variables('gatewayOrigin')]")
  assert.equal(
    vars.settings.find((v) => v.name === 'VIVANT_MODEL_GATEWAY_ORIGIN').value,
    "[variables('gateway')]",
  )
  assert.match(vars.gateway, /https:.*gatewayKey.*fail\(/)
  assert.match(
    vars.runtimeEnv,
    /concat\(variables\('settings'\).*empty\(variables\('gateway'\)\).*'VIVANT_APIM_KEY_MAIN', 'secretRef', variables\('gatewaySecret'\)/,
  )
  assert.doesNotMatch(vars.runtimeEnv, /parameters\('gatewayKey'\)/)
  assert.match(
    vars.gatewaySecrets,
    /empty\(variables\('gateway'\)\).*variables\('gatewaySecret'\), 'value', parameters\('gatewayKey'\)/,
  )
  for (const template of [main, application]) {
    assert.equal(template.parameters.gatewayKey.type.toLowerCase(), 'securestring')
    assert.equal(template.parameters.gatewayKey.defaultValue, '')
  }
}

function checkInternalKnowledge(main, { application, knowledge }) {
  const deployment = main.resources.knowledge
  assert.equal(deployment.condition, undefined)
  assert.ok(main.resources.application.dependsOn.includes('knowledge'))
  const inputs = deployment.properties.parameters
  assert.equal(inputs.appPrincipalId.value, "[reference('runtime').outputs.appPrincipalId.value]")
  assert.equal(inputs.vnetId.value, "[reference('network').outputs.vnetId.value]")
  assert.equal(inputs.endpointSubnetId.value, "[reference('network').outputs.endpointSubnetId.value]")
  const { search, endpoint, zone, link, zoneGroup, appRead, sourceRead, syncDocuments, syncDefinitions } = knowledge.resources
  assert.match(knowledge.variables.serviceName, /iq-\{0\}-\{1\}.*prefix.*suffix/)
  assert.equal(search.sku.name, "[parameters('searchSku')]")
  assert.equal(search.identity.type, 'SystemAssigned')
  assert.equal(search.properties.publicNetworkAccess, 'Disabled')
  assert.equal(search.properties.disableLocalAuth, true)
  assert.equal(search.properties.semanticSearch, 'standard')
  assert.equal(search.properties.partitionCount, 1)
  assert.equal(search.properties.replicaCount, "[parameters('searchReplicas')]")
  assert.equal(endpoint.properties.subnet.id, "[parameters('endpointSubnetId')]")
  const connection = endpoint.properties.privateLinkServiceConnections[0].properties
  assert.deepEqual(connection.groupIds, ['searchService'])
  assert.equal(connection.privateLinkServiceId, "[resourceId('Microsoft.Search/searchServices', variables('serviceName'))]")
  assert.equal(zone.name, 'privatelink.search.windows.net')
  assert.equal(link.properties.virtualNetwork.id, "[parameters('vnetId')]")
  assert.equal(link.properties.registrationEnabled, false)
  assert.equal(link.properties.resolutionPolicy, 'NxDomainRedirect')
  assert.ok(zoneGroup.dependsOn.includes('link') && zoneGroup.dependsOn.includes('endpoint'))
  assert.ok(zoneGroup.properties.privateDnsZoneConfigs[0].properties.privateDnsZoneId.includes(zone.name))
  assert.match(knowledge.variables.reader, /1407120a-92aa-4202-b7e9-c0e197c71c8f/)
  assert.match(knowledge.variables.definitions, /7ca78c08-252a-4471-8644-bb5ff32d4ba0/)
  assert.match(knowledge.variables.documents, /8ebe5a00-799e-43f5-93ac-243d3dce84a7/)
  for (const [role, permission] of [[appRead, 'reader'], [sourceRead, 'reader'], [syncDocuments, 'documents'], [syncDefinitions, 'definitions']]) {
    assert.equal(role.scope, connection.privateLinkServiceId)
    assert.equal(role.properties.principalType, 'ServicePrincipal')
    assert.equal(role.properties.roleDefinitionId, "[variables('" + permission + "')]")
  }
  assert.equal(appRead.properties.principalId, "[parameters('appPrincipalId')]")
  assert.match(sourceRead.properties.principalId, /reference\('search'.*identity\.principalId/)
  assert.equal(syncDefinitions.properties.principalId, "[reference('syncIdentity').principalId]")
  assert.equal(syncDocuments.properties.principalId, syncDefinitions.properties.principalId)
  const params = main.resources.application.properties.parameters
  assert.equal(params.knowledgeOrganization.value, "[reference('knowledge').outputs.organization.value]")
  assert.equal(params.knowledgeSyncIdentityId.value, "[reference('knowledge').outputs.syncIdentityId.value]")
  assert.equal(params.knowledgeSyncClientId.value, "[reference('knowledge').outputs.syncClientId.value]")
  const { settings, syncSettings, knowledgeName } = application.variables
  const env = Object.fromEntries(settings.map(({ name, value }) => [name, value]))
  assert.match(knowledgeName, /knowledgeOrganization.*iq-.*name.*fail/)
  assert.equal(env.VIVANT_KNOWLEDGE_ENDPOINT, "[format('https://{0}.search.windows.net', variables('knowledgeName'))]")
  assert.equal(env.VIVANT_KNOWLEDGE_ORGANIZATION, "[variables('knowledgeName')]")
  assert.match(env.VIVANT_KNOWLEDGE_RETRIEVAL, /knowledgeRetrieval/)
  assert.match(env.VIVANT_ENTERPRISE_KNOWLEDGE_RETRIEVAL, /enterpriseKnowledgeRetrieval/)
  assert.equal(env.VIVANT_KNOWLEDGE_SYNC_CLIENT_ID, undefined)
  const { app, scheduler, knowledgeSync } = application.resources
  for (const other of [app, scheduler]) assert.doesNotMatch(JSON.stringify(other), /knowledgeSyncIdentityId|knowledgeSyncClientId/)
  assert.ok(knowledgeSync.dependsOn.includes('app'))
  assert.equal(knowledgeSync.identity.type, 'UserAssigned')
  assert.deepEqual(Object.keys(knowledgeSync.identity.userAssignedIdentities).sort(), [
    "[format('{0}', parameters('appIdentityId'))]",
    "[format('{0}', parameters('knowledgeSyncIdentityId'))]",
  ])
  assert.match(knowledgeSync.name, /'k-\{0\}-\{1\}'.*prefix.*suffix/)
  assert.match(JSON.stringify(knowledgeSync.identity), /appIdentityId.*knowledgeSyncIdentityId/)
  assert.equal(knowledgeSync.properties.environmentId, app.properties.environmentId)
  const { configuration, template } = knowledgeSync.properties
  assert.equal(application.variables.syncDisabled, "[equals(tryGet(parameters('knowledgeRetrieval'), 'mode'), 'off')]")
  assert.equal(configuration.triggerType, "[if(variables('syncDisabled'), 'Manual', 'Schedule')]")
  assert.equal(configuration.manualTriggerConfig,
    "[if(variables('syncDisabled'), createObject('parallelism', 1, 'replicaCompletionCount', 1), null())]")
  assert.equal(configuration.scheduleTriggerConfig,
    "[if(variables('syncDisabled'), null(), createObject('cronExpression', '*/15 * * * *', 'parallelism', 1, 'replicaCompletionCount', 1))]")
  assert.equal(configuration.replicaRetryLimit, 0)
  assert.ok(configuration.replicaTimeout > 0 && configuration.replicaTimeout < 900)
  assert.deepEqual(configuration.registries, app.properties.configuration.registries)
  const [sync] = template.containers
  assert.deepEqual(sync.command, ['node'])
  assert.deepEqual(sync.args, ['server/knowledgeIndexCli.ts', '--sync'])
  assert.equal(sync.image, app.properties.template.containers[0].image)
  assert.match(sync.env, /syncSettings.*VIVANT_KNOWLEDGE_SYNC_CLIENT_ID.*knowledgeSyncClientId/)
  for (const key of ['VIVANT_KNOWLEDGE_RETRIEVAL', 'VIVANT_KNOWLEDGE_ENDPOINT', 'VIVANT_KNOWLEDGE_ORGANIZATION', 'VIVANT_PG_HOST', 'VIVANT_HOST', 'AZURE_CLIENT_ID']) {
    assert.ok(env[key] && syncSettings.includes(key))
  }
  assert.doesNotMatch(JSON.stringify(knowledgeSync) + syncSettings, /VIVANT_ENTERPRISE|COPILOT_STUDIO|APIM|MODEL_|secret|scheduledJobMinutes/i)
  assert.match(main.outputs.VIVANT_KNOWLEDGE_SYNC_JOB.value, /foundation.*application.*knowledgeSyncJob/)
  const deploymentSpec = readFileSync(join(cwd, '../azure.yaml'), 'utf8').replaceAll('\r\n', '\n')
  assert.ok(deploymentSpec.includes('\nworkflows:\n  up:\n    - azd: provision\n'))
  assert.ok(deploymentSpec.includes([
    '\nhooks:',
    '  preprovision:',
    '    shell: pwsh',
    '    run: ./scripts/deployment/validate-params.ps1',
    '  postprovision:',
    '    shell: pwsh',
    '    run: ./scripts/deployment/start-knowledge-sync.ps1',
  ].join('\n')))
}

function checkModelProfile(main, { application }) {
  const names = (...kinds) => definitions.filter(d => kinds.includes(d.kind)).map(d => d.id).sort()
  const lists = {
    executionModels: names('text'),
    assetModels: names('embedding', 'image'),
    unavailableModels: names('text', 'embedding', 'image'),
  }
  const routes = {
    text: ['resource', 'deployment', 'name'],
    voice: ['resource', 'deployment'],
    decision: ['resource', 'deployment'],
    organization: ['text', 'voice', 'sol', 'astra'],
    defaults: ['secretary', 'design', 'execution'],
  }
  const keys = [...Object.keys(routes), 'speech', ...Object.keys(lists)]
  for (const template of [main, application]) {
    // Imported type names can be qualified in the outer template.
    const resolveType = schema => template.definitions[schema.$ref.split('/').at(-1)]
    const profile = resolveType(inputFields(template).modelProfile)
    assert.equal(profile.additionalProperties, false)
    assert.deepEqual(Object.keys(profile.properties).sort(), keys.toSorted())
    assert.deepEqual(profile.properties.speech, { type: 'bool', allowedValues: [true], nullable: true })
    for (const [field, allowed] of Object.entries(routes)) {
      const route = resolveType(profile.properties[field])
      assert.equal(route.additionalProperties, false)
      assert.deepEqual(Object.keys(route.properties).sort(), allowed.toSorted())
    }
    for (const [field, ids] of Object.entries(lists)) {
      const list = profile.properties[field]
      assert.equal(list.type, 'array')
      assert.equal(list.nullable, true)
      assert.equal(list.minLength, 1)
      const allowed = list.allowedValues ?? resolveType(list.items).allowedValues
      assert.deepEqual(allowed.toSorted(), ids, field)
    }
  }
  const { validProfile, registrations } = application.variables
  assert.ok(validProfile.includes(`fields(parameters('modelProfile'), createArray('${keys.join("', '")}'))`))
  // Bicep models optional properties as nullable. Explicit null is not consent.
  assert.ok(validProfile.includes("or(not(contains(parameters('modelProfile'), 'speech')), coalesce(tryGet(parameters('modelProfile'), 'speech'), false()))"))
  assert.match(validProfile, /decisionRoute.*resource.*provider.*decisionRoute.*deployment.*decision-1-1/)
  assert.match(validProfile, /not\(empty\(variables\('executionModels'\)\)\)/)
  assert.doesNotMatch(validProfile, /not\(empty\(variables\('executionModels'\)\)\), contains\(parameters\('modelProfile'\), 'decision'\)/)
  assert.match(validProfile, /not\(contains\(variables\('unavailableModels'\), variables\('textRoute'\).deployment\)\)/)
  assert.equal(registrations, "[concat(variables('executionModels'), variables('assetModels'), variables('unavailableModels'))]")
  assert.ok(validProfile.includes("equals(length(union(variables('registrations'), variables('registrations'))), length(variables('registrations')))"))
}

function checkHosted(main, { application }) {
  const { app, employee, invokeEmployee } = application.resources
  const params = main.resources.application.properties.parameters
  const vars = application.variables
  assert.match(main.variables.bindingsMatch, /equals.*empty.*modelProfile.*empty.*hayatoBinding.*foundation.*specialistBindings.*not.*empty.*hayatoBinding/)
  for (const [name, key] of [['VIVANT_MODEL_PROFILE', 'modelProfile'], ['VIVANT_HAYATO_BINDING', 'hayatoBinding']]) {
    for (const template of [main, application]) {
      if (template === application) assert.deepEqual(template.parameters[key].defaultValue, {})
      assert.doesNotMatch(JSON.stringify(template.outputs), new RegExp(key))
    }
    assert.equal(params[key].value, `[parameters('configuration').${key}]`)
    const field = vars.settings.find((entry) => entry.name === name)
    const gate =
      key === 'modelProfile'
        ? "and(not(empty(parameters('modelProfile'))), variables('bound'))"
        : "variables('bound')"
    assert.equal(field?.value, `[if(${gate}, string(parameters('${key}')), '')]`)
  }
  assert.equal(params.projectEndpoint.value, "[reference('foundry').outputs.projectEndpoint.value]")
  assert.equal(params.projectPrincipalId.value, "[reference('foundry').outputs.projectPrincipalId.value]")
  assert.equal(params.appPrincipalId.value, "[reference('runtime').outputs.appPrincipalId.value]")
  const keys = ['employeeId', 'name', 'endpoint', 'tenantId', 'objectId', 'revision', 'version', 'imageDigest']
  assert.deepEqual(vars.receiptKeys, keys)
  for (const template of [main, application]) {
    const list = inputFields(template).specialistBindings
    assert.equal(list.type, 'array')
    assert.equal(list.maxLength, Object.keys(hostedPosts).length)
    if (template === application) assert.deepEqual(list.defaultValue, [])
    assert.deepEqual(list.items, { $ref: '#/definitions/SpecialistBinding' })
    const receipt = template.definitions.SpecialistBinding
    assert.equal(receipt.type, 'object')
    assert.equal(receipt.additionalProperties, false)
    assert.deepEqual(Object.keys(receipt.properties).sort(), [...keys, 'role'].sort())
    for (const field of keys) {
      assert.deepEqual(receipt.properties[field], field === 'revision'
        ? { type: 'int', minValue: 1, maxValue: Number.MAX_SAFE_INTEGER }
        : { type: 'string' })
    }
    assert.equal(receipt.properties.role.type, 'string')
    assert.deepEqual(receipt.properties.role.allowedValues.toSorted(), Object.keys(hostedPosts).sort())
    const jobList = inputFields(template).workerBindings
    assert.equal(jobList.type, 'array')
    assert.equal(jobList.maxLength, 128)
    if (template === application) assert.deepEqual(jobList.defaultValue, [])
    assert.deepEqual(jobList.items, { $ref: '#/definitions/WorkerBinding' })
    const job = template.definitions.WorkerBinding
    assert.equal(job.additionalProperties, false)
    assert.deepEqual(Object.keys(job.properties).sort(), [...keys, 'role', 'kind', 'scope'].sort())
    for (const field of keys) assert.deepEqual(job.properties[field], receipt.properties[field])
    assert.deepEqual(job.properties.kind.allowedValues.toSorted(), ['trial', 'worker'])
    for (const field of ['scope', 'role']) {
      assert.deepEqual(job.properties[field], { type: 'string', minLength: 1, maxLength: 256 })
    }
    assert.doesNotMatch(JSON.stringify(template.outputs), /specialistBindings|workerBindings/)
  }
  assert.equal(params.specialistBindings.value, "[parameters('configuration').specialistBindings]")
  const specialistField = vars.settings.filter((e) => e.name === 'VIVANT_SPECIALIST_BINDINGS')
  assert.equal(specialistField.length, 1)
  assert.equal(specialistField[0].value,
    "[if(and(variables('bound'), not(empty(parameters('specialistBindings')))), string(parameters('specialistBindings')), '')]")
  assert.match(vars.bound, /modelProfile.*hayatoBinding.*specialistBindings.*false\(\).*validProfile.*validBindings.*fail\(/)
  assert.match(vars.validProfile, /fields.*textRoute.*voiceRoute.*decisionRoute.*approval/)
  assert.doesNotMatch(vars.validProfile, /keyResourceGroup|keyEnv|keyHeader|url/)
  assert.match(main.variables.bindingsMatch, /workerBindings.*not.*empty.*hayatoBinding/)
  assert.match(params.workerBindings.value, /coalesce.*configuration.*workerBindings.*createArray/)
  const jobs = vars.settings.filter((e) => e.name === 'VIVANT_WORKER_BINDINGS')
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].value,
    "[if(and(variables('bound'), not(empty(parameters('workerBindings')))), string(parameters('workerBindings')), '')]")
  assert.match(vars.bound, /workerBindings.*validBindings.*fail/)
  assert.equal(vars.bindings, "[concat(createArray(parameters('hayatoBinding')), parameters('specialistBindings'), parameters('workerBindings'))]")
  assert.match(vars.workerPosts, /workerBindings.*kind.*scope.*role/)
  assert.match(vars.validBindings, /base64.*workerBindings.*163840.*11.*kind.*scope.*role.*trial.*revision.*trial-.*platform/)
  assert.equal(vars.approvedAgents, "[if(variables('bound'), variables('bindings'), createArray())]")
  assert.match(vars.roles, /map\(parameters\('specialistBindings'\).*\.role/)
  assert.match(vars.identifiers, /flatten\(map\(variables\('bindings'\).*employeeId.*objectId/)
  for (const list of ["variables('roles')", "variables('workerPosts')", "variables('identifiers')"]) {
    assert.ok(vars.validBindings.includes(`equals(length(union(${list}, ${list})), length(${list}))`))
  }
  assert.match(vars.validBindings, /hayatoBinding.*8.*fields.*receiptKeys.*specialistBindings.*9.*fields.*receiptKeys.*role/)
  assert.match(vars.validBindings, /filter\(variables\('bindings'\).*uuid.*employeeId.*uuid.*objectId.*appPrincipalId.*projectPrincipalId.*agentNameFor/)
  assert.match(vars.validBindings, /projectEndpoint.*services\.ai\.azure\.com\/api\/projects\/.*endpoint.*projectEndpoint.*tenant\(\)\.tenantId/)
  assert.match(vars.validBindings, /revision.*validVersion.*version.*digest.*imageDigest/)
  const functions = application.functions.find(fn => fn.namespace === '__bicep').members
  assert.match(functions.agentNameFor.output.value, /va-.*replace\(parameters\('id'\), '-', ''/)
  assert.match(functions.validVersion.output.value, /16.*startsWith.*only.*0123456789/)
  assert.equal(employee.existing, true)
  assert.equal(employee.properties, undefined)
  assert.ok(employee.copy && invokeEmployee.copy)
  assert.match(employee.name, /accountName.*projectName.*approvedAgents.*copyIndex\(\).*\.name/)
  assert.match(invokeEmployee.scope, /Microsoft\.CognitiveServices\/accounts\/projects\/agents'.*accountName.*projectName.*approvedAgents.*copyIndex\(\).*\.name/)
  assert.equal(invokeEmployee.name,
    `[guid(${invokeEmployee.scope.slice(1, -1)}, parameters('appPrincipalId'), variables('consumerRole'))]`)
  assert.match(vars.consumerRole, /eed3b665-ab3a-47b6-8f48-c9382fb1dad6/)
  assert.deepEqual(invokeEmployee.properties, {
    principalId: "[parameters('appPrincipalId')]",
    principalType: 'ServicePrincipal',
    roleDefinitionId: "[variables('consumerRole')]",
  })
  assert.ok(app.dependsOn.includes('invokeEmployee'))
}

function checkAccess(main, { application }) {
  const deployment = main.resources.application
  assert.deepEqual(inputFields(main).phase.allowedValues.toSorted(), ['access', 'application', 'foundation'])
  assert.equal(main.variables.phase, "[parameters('configuration').phase]")
  assert.equal(deployment.condition, "[not(equals(variables('phase'), 'foundation'))]")
  assert.equal(deployment.properties.parameters.enableIngress.value, "[equals(variables('phase'), 'access')]")
  for (const key of ['operatorObjectId', 'allowedIPv4', 'loginClientId', 'imageDigest']) {
    assert.equal(deployment.properties.parameters[key].value, `[parameters('configuration').${key}]`)
  }
  assert.equal(application.parameters.enableIngress.defaultValue, false)
  const { ingress, secrets } = application.resources.app.properties.configuration
  assert.equal(ingress.external, "[parameters('enableIngress')]")
  assert.equal(ingress.allowInsecure, false)
  assert.equal(application.variables.ipv4Range, "[format('{0}/32', parameters('allowedIPv4'))]")
  assert.match(application.variables.singleHost, /parseCidr.*variables\('ipv4Range'\), fail\(/)
  const rule = "createObject('name', 'operator', 'action', 'Allow', 'ipAddressRange', variables('singleHost'))"
  assert.equal(
    ingress.ipSecurityRestrictions,
    `[if(parameters('enableIngress'), createArray(${rule}), createArray())]`,
  )
  const auth = application.resources.auth.properties
  assert.equal(auth.platform.enabled, true)
  assert.equal(auth.httpSettings.requireHttps, true)
  assert.equal(auth.globalValidation.unauthenticatedClientAction, 'RedirectToLoginPage')
  assert.deepEqual(auth.globalValidation.excludedPaths ?? [], [])
  const provider = auth.identityProviders.azureActiveDirectory
  assert.equal(provider.enabled, true)
  assert.equal(provider.registration.clientId, "[parameters('loginClientId')]")
  assert.deepEqual(provider.validation.allowedAudiences, [provider.registration.clientId])
  assert.match(provider.registration.openIdIssuer, /tenant\(\)\.tenantId/)
  assert.deepEqual(provider.validation.defaultAuthorizationPolicy.allowedPrincipals, {
    identities: ["[parameters('operatorObjectId')]"],
  })
  // The only two reads pass the secure parameter to the module and then to ACA.
  for (const template of [main, application]) {
    const secret = template.parameters.loginClientSecret
    assert.equal(secret.type.toLowerCase(), 'securestring')
    assert.ok(!secret.defaultValue)
  }
  const ref = "parameters('loginClientSecret')"
  assert.equal(JSON.stringify(main).split(ref).length - 1, 2)
  assert.ok(deployment.properties.parameters.loginClientSecret.value === '[' + ref + ']')
  assert.ok(secrets.includes(`createObject('name', variables('secretName'), 'value', ${ref})`))
  assert.ok(secrets.includes("variables('gatewaySecrets')"))
  assert.equal(provider.registration.clientSecretSettingName, "[variables('secretName')]")
}

const main = compile()
checkConfiguration(main)
const modules = checkModules(main)
checkData(modules)
checkRuntime(modules)
checkScheduledJob(main, modules)
checkInternalKnowledge(main, modules)
checkModelProfile(main, modules)
checkHosted(main, modules)
checkAccess(main, modules)
console.log(`Bicep ${files.length}件のlint、mainのビルド、dev・stg・prodの公開例と試作環境の構成検査に合格しました。Azureへの接続はありません。`)
