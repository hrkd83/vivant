// configFile は公開済みの設定のみ選択できます。環境名とは独立です。
@export()
type ConfigFile = '../infra/config/dev.json' | '../infra/config/stg.json' | '../infra/config/prod.json'

var profiles = {
  '../infra/config/dev.json': loadJsonContent('../config/dev.json').capacityProfile
  '../infra/config/stg.json': loadJsonContent('../config/stg.json').capacityProfile
  '../infra/config/prod.json': loadJsonContent('../config/prod.json').capacityProfile
}

var apps = loadJsonContent('../config/capacity/container-apps.json')
var db = loadJsonContent('../config/capacity/postgresql.json')
var registry = loadJsonContent('../config/capacity/container-registry.json')
var knowledge = loadJsonContent('../config/capacity/search.json')

@export()
var capacity = toObject(items(profiles), item => item.key, item => union(
  apps.common, apps.profiles[item.value],
  db.common, db.profiles[item.value],
  registry.common, registry.profiles[item.value],
  knowledge.common, knowledge.profiles[item.value]
))
