import assert from 'node:assert/strict'
import test from 'node:test'
import { identifyFoundryRate } from './foundryRates.ts'

const astra = {
  serviceName: 'Foundry Models',
  productName: 'Azure OpenAI GPT6',
  productId: 'DZH318XZN65X',
  armRegionName: 'eastus2',
  unitOfMeasure: '1M',
  skuId: 'DZH318XZN65X/0GFQ',
  meterName: '6.3 astra ShortCo Inp Std Gl 1M Tokens',
  skuName: '61 terra ShortCo Inp Flex Gl',
}

test('GPT-6.3 Astraの公開SKUがTerra Flexと記載された8件を課金項目ごとに照合する', () => {
  const cases = [
    ['ShortCo Inp', 'DZH318XZN65X/0GFQ', 'input'],
    ['ShortCo Opt', 'DZH318XZN65X/0GDG', 'output'],
    ['ShortCo Cd Inp', 'DZH318XZN65X/0GDZ', 'cacheRead'],
    ['ShortCo Cd Wr', 'DZH318XZN65X/0GM2', 'cacheWrite'],
    ['LongCo Inp', 'DZH318XZN65X/0GD0', 'other'],
    ['LongCo Opt', 'DZH318XZN65X/0GHM', 'other'],
    ['LongCo Cd Inp', 'DZH318XZN65X/0GGV', 'other'],
    ['LongCo Cd Wr', 'DZH318XZN65X/0GGQ', 'other'],
  ] as const
  for (const [mode, skuId, kind] of cases) {
    const row = {
      ...astra,
      skuId,
      skuName: '61 terra ' + mode + ' Flex Gl',
      meterName: '6.3 astra ' + mode + ' Std Gl 1M Tokens',
    }
    assert.deepEqual(identifyFoundryRate(row), { model: 'gpt-6.3-astra', kind, skuMismatch: true })
  }
})

test('Astraの例外はID、地域、製品、単位、SKUとメーターの組が一致する場合に限る', () => {
  for (const change of [
    { skuId: 'DZH318XZN65X/0GDG' },
    { skuId: crypto.randomUUID() },
    { productId: 'DZH318Z0V4PL' },
    { productName: 'Azure OpenAI Media' },
    { serviceName: 'Foundry Tools' },
    { armRegionName: 'global' },
    { unitOfMeasure: '1K' },
    { skuName: '61 terra ShortCo Opt Flex Gl' },
    { skuName: '61 terra ShortCo Inp Std Gl' },
    { meterName: '6.3 astra ShortCo Opt Std Gl 1M Tokens' },
    { meterName: '6.3 astra ShortCo Inp Std DZ 1M Tokens' },
    { meterName: '6.3 astra ShCo Cd Wr 12hr Std Gl 1M Tokens' },
    { meterName: '61 terra ShortCo Inp Flex Gl 1M Tokens' },
  ])
    assert.equal(identifyFoundryRate({ ...astra, ...change }), undefined, JSON.stringify(change))
})

test('Astraの標準SKUとメーターが一致すれば訂正後の表記も採用する', () => {
  for (const skuName of ['6.3 astra ShortCo Inp Std Gl', '6.3-astra ShCo Inp Std Gl']) {
    const row = { ...astra, skuId: crypto.randomUUID(), skuName, meterName: skuName + ' 1M Tokens' }
    assert.deepEqual(identifyFoundryRate(row), { model: 'gpt-6.3-astra', kind: 'input' })
  }
})

test('GPT-Live 1.1の新表記と従来の時間単価を区別し、別地域区分や版の不一致を除外する', () => {
  const live = {
    serviceName: 'Foundry Models',
    productName: 'Azure OpenAI Media',
    armRegionName: 'eastus2',
    unitOfMeasure: '1 Hour',
    skuName: 'gpt-live-1.1 Gl',
    meterName: 'gpt-live-1.1 Gl Unit',
  }
  assert.deepEqual(identifyFoundryRate(live), { model: 'gpt-live-1.1', kind: 'other' })
  assert.deepEqual(identifyFoundryRate({ ...live, skuName: 'Live 1 Gl', meterName: 'Live 1 Gl Unit' }), {
    model: 'gpt-live-1',
    kind: 'other',
  })
  for (const change of [
    { skuName: 'gpt-live-1.1 Dz', meterName: 'gpt-live-1.1 Dz Unit' },
    { skuName: 'Live 1 Gl' },
    { unitOfMeasure: '1M' },
    { productName: 'Azure OpenAI GPT6' },
  ])
    assert.equal(identifyFoundryRate({ ...live, ...change }), undefined, JSON.stringify(change))
})
