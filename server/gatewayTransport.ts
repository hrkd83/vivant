import dns from 'node:dns'
import { Agent } from 'undici'
import { publicAddress } from './narrativeSources.ts'
import { gatewayOrigin, gatewayPaths } from './modelGateway.ts'

// For gateways supplied by an operator in the UI, validate DNS answers
// inside the actual TLS connection. A configured private APIM may still
// resolve inside its company's network.
const external = new Agent({
  headersTimeout: 0,
  bodyTimeout: 0,
  connect: {
    autoSelectFamily: false,
    lookup(name, _options, done) {
      dns.lookup(name + '.', { all: true }, (error, addresses) => {
        if (error || !addresses.length || !addresses.every(({ address }) => publicAddress(address))) {
          done(new Error('ゲートウェイの接続先を確認できません。'), '', 0)
          return
        }
        const target = addresses.find(({ family }) => family === 4) ?? addresses[0]
        done(null, target.address, target.family)
      })
    },
  },
})

export function gatewayTransport(url: string) {
  if (!Object.values(gatewayPaths).some((suffix) => url.endsWith(suffix))) return {}
  if (new URL(url).origin === gatewayOrigin()) return {}
  return { dispatcher: external }
}
