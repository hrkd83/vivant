import snapshot from './foundrySnapshot.json' with { type: 'json' }

// Regional listings are discovery metadata only. No deployment name, endpoint
// permission or credentials are derived from this data.
export const foundryCatalog: {
  asOf: string
  region: string
  models: {
    id: string
    provider: string
    purpose: string
    regions: string[]
    interfaces?: string[]
    documented?: boolean
  }[]
} = snapshot
