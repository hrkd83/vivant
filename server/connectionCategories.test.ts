import assert from 'node:assert/strict'
import test from 'node:test'
import { candidateCategories, modelCategories } from '../src/connectionCategories.ts'
import { foundryCatalog } from './legacyCatalog.ts'
import { definitions } from './modelCatalog.ts'

test('用途を提供表だけで確認できないモデルは明確な種別だけを分類し、それ以外は未確認にする', () => {
  const classify = (id: string) => candidateCategories({ id, purpose: '用途未確認' })
  assert.deepEqual(classify('unknown-future-model'), ['用途未確認'])
  assert.deepEqual(classify('delivery-tool'), ['用途未確認'])
  assert.deepEqual(classify('gpt-image-2.6-flare'), ['画像生成'])
  assert.deepEqual(classify('MAI-Image-2.5'), ['画像生成'])
  assert.deepEqual(classify('FLUX.2-pro'), ['画像生成'])
  assert.deepEqual(classify('Cohere-Embed-V5-Fast'), ['埋め込み'])
  assert.deepEqual(classify('Cohere-rerank-v4.0-fast'), ['検索・文書解析'])
  assert.deepEqual(classify('mistral-ocr-4-0'), ['検索・文書解析'])
  assert.deepEqual(classify('gpt-4o-mini-tts'), ['音声'])
  assert.deepEqual(classify('gpt-live-transcribe'), ['リアルタイム音声', '音声'])
  assert.deepEqual(classify('gpt-realtime-2'), ['リアルタイム音声'])
  assert.deepEqual(classify('gpt-5.4'), ['テキスト生成'])
  assert.deepEqual(classify('model-router'), ['意思決定'])
})

test('地域カタログと未配備の接続定義に、重複しない既定タグを付ける', () => {
  for (const model of [...foundryCatalog.models, ...definitions]) {
    const tags = candidateCategories(model)
    assert.ok(tags.length && tags.every((tag) => modelCategories.some((name) => name === tag)), model.id)
    assert.equal(new Set(tags).size, tags.length, model.id)
  }
  const kinds = { text: 'テキスト生成', image: '画像生成', decision: '意思決定', embedding: '埋め込み' }
  for (const model of definitions)
    assert.deepEqual(candidateCategories(model), [kinds[model.kind]], model.id)
})

test('双方向音声と音声処理を分け、リアルタイムの文字起こし・翻訳は双方に含める', () => {
  const voice = (purpose: string, ...interfaces: string[]) =>
    candidateCategories({ id: 'voice', purpose, interfaces })
  assert.deepEqual(voice('音声会話', 'Live'), ['リアルタイム音声'])
  assert.deepEqual(voice('音声会話', 'Realtime'), ['リアルタイム音声'])
  assert.deepEqual(voice('音声会話', 'Chat Completions'), ['音声'])
  assert.deepEqual(voice('音声合成', 'Audio Speech', 'Realtime'), ['音声'])
  assert.deepEqual(voice('音声認識', 'Audio Transcriptions'), ['音声'])
  assert.deepEqual(voice('音声認識', 'Realtime Transcription'), ['リアルタイム音声', '音声'])
  assert.deepEqual(voice('音声翻訳', 'Realtime Translation'), ['リアルタイム音声', '音声'])
})

test('複数のAPIを持つモデルでも主用途を基準にする', () => {
  const classify = (purpose: string) =>
    candidateCategories({ id: 'sample', purpose, interfaces: ['Chat Completions', 'Decision API'] })
  assert.deepEqual(classify('モデルの振り分け'), ['意思決定'])
  assert.deepEqual(classify('検索結果の再順位付け'), ['検索・文書解析'])
  assert.deepEqual(classify('文書解析・文字認識'), ['検索・文書解析'])
  assert.deepEqual(classify('コード生成'), ['テキスト生成'])
  assert.deepEqual(classify('テキスト生成'), ['テキスト生成'])
  assert.deepEqual(classify('動画生成'), ['動画生成'])
})
