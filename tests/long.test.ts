import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseOutput, merge, plan, newMemo, stamp } from '../src/model.ts'
import { readFileSync } from 'node:fs'
import { build } from '../src/exports.ts'
import { split } from '../src/split.ts'
import { poll } from '../src/gemini.ts'
import { Input, BlobSource, MP4 } from 'mediabunny'
const voice = new File(
  [new Uint8Array(readFileSync('public/sample.m4a'))],
  'sample.m4a',
)
const raw = (words: string) =>
  '<<<WORDS>>>\n' + words + '\n<<<END_WORDS>>>\n<<<NOTES>>>\n紀錄\n<<<END>>>'
test('兩小時八段及 360 行時間定位，最後一行保留在 TXT', () => {
  const groups = plan(7200)
  assert.equal(groups.length, 8)
  assert.equal(plan(3600).length, 4)
  const result = merge(
    groups.map((g, n) => {
      const offset = n ? g.start - 3 : 0
      const text = Array.from(
        { length: 45 },
        (_, i) =>
          '[' +
          stamp(i * 20 + g.start - offset) +
          '] 會議內容第' +
          (n * 45 + i + 1) +
          '段',
      ).join('\n')
      return { ...g, offset, result: parseOutput(raw(text), g.end - offset) }
    }),
  )
  assert.equal(result.done, true)
  assert.equal(result.parts.length, 360)
  assert.equal(result.parts[180].start, 3600)
  const txt = build({ ...newMemo(voice, 7200), ...result }, undefined, {
    words: true,
    notes: false,
    audio: false,
  }).text
  assert.ok(txt.endsWith('[01:59:40] 會議內容第360段'))
})
test('保留截斷文字、格式異常與缺漏段落，統整不取代逐字稿', () => {
  const a = parseOutput(
    '<<<WORDS>>>\n[00:00:00] 前段\n[00:07] 最後半句',
    30,
    true,
  )
  assert.equal(a.parts.length, 2)
  assert.equal(a.done, false)
  assert.ok(parseOutput('<<<WORDS>>>\n[00:00] 發言\n<<<END_WORDS>>>', 10).done)
  assert.equal(parseOutput('<<<NOTES>>>\n只有摘要\n<<<END>>>', 6).done, false)
  const m = merge([
    { start: 0, end: 30, offset: 0, result: a },
    { start: 30, end: 60, offset: 27, failure: '未完成' },
  ])
  assert.match(m.warning, /00:30–01:00/)
  assert.equal(m.parts[1].words, '最後半句')
  assert.ok(!parseOutput(raw('[00:00] 開始\n[02:00] 第二段'), 122).done)
})
test('重疊處只去掉相同時間的整句，同句轉述及短詞保留', () => {
  const same = '這一段在兩邊都有出現'
  const m = merge([
    {
      start: 0,
      end: 30,
      offset: 0,
      result: parseOutput(raw('[00:28] ' + same), 30),
    },
    {
      start: 30,
      end: 60,
      offset: 27,
      result: parseOutput(
        raw(
          '[00:01] ' + same + '\n[00:04] ' + same + '\n[00:05] 好\n[00:06] 好',
        ),
        33,
      ),
    },
  ])
  assert.equal(m.parts.length, 4)
  assert.equal(m.parts[1].start, 31)
})
test('實際無損分裝合成 M4A，兩個音軌都可重新讀取', async () => {
  let i = 0
  for await (const { blob, offset } of split(voice, [
    { start: 0, end: 4 },
    { start: 4, end: 5.515 },
  ])) {
    const input = new Input({ source: new BlobSource(blob), formats: [MP4] })
    assert.ok(await input.getPrimaryAudioTrack())
    assert.ok(
      Math.abs((await input.computeDuration()) + offset - (i ? 5.515 : 4)) <
        0.14,
    )
    input.dispose()
    i++
  }
  assert.equal(i, 2)
})
test('收件只查未完成段落，其他段落保留，不重送錄音', async () => {
  const old = globalThis.fetch
  const m = {
    ...newMemo(voice, 60),
    slices: [
      { start: 0, end: 30, offset: 0, task: 'a' },
      { start: 30, end: 60, offset: 27, task: 'b' },
    ],
  }
  let count = 0
  globalThis.fetch = async (url, opts) => {
    assert.equal(url, '/api/poll')
    const id = JSON.parse(String(opts?.body)).id
    count++
    return Response.json(
      id === 'b' && count === 2
        ? { state: 'running', id }
        : { state: 'ready', raw: raw('[00:03] ' + id) },
    )
  }
  try {
    const once = await poll(m, 'fake')
    assert.equal(once.phase, 'running')
    const end = await poll(once, 'fake')
    assert.equal(end.phase, 'ready')
    assert.equal(count, 3)
    assert.equal(end.parts[1].start, 30)
    assert.deepEqual(
      end.parts.map((p) => p.words),
      ['a', 'b'],
    )
  } finally {
    globalThis.fetch = old
  }
})
