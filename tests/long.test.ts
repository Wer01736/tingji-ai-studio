import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseOutput, merge, plan, newMemo, stamp } from '../src/model.ts'
import { readFileSync } from 'node:fs'
import { build } from '../src/exports.ts'
import { split } from '../src/split.ts'
import { poll, retryFailed, sliceSummary, maybeAutoSummarize } from '../src/gemini.ts'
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
  const txt = build({ ...newMemo(voice, 7200), ...result }, {
    words: true,
    notes: false,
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

test('第二段雲端失敗就停。重開紀錄後從第二段續跑並保留第一段修訂', async (t) => {
  const m = {
    ...newMemo(voice, 5.515),
    mode: 'transcribe' as const,
    slices: [0, 1, 2, 4].map((start, i) => ({
      start, end: [1, 2, 4, 5.515][i], offset: start,
    })),
  }
  let sent = 0
  const saved: string[] = []
  const calls: string[] = []
  const ready = (line: string) => Response.json({ state: 'ready', raw: '[00:00] ' + line })
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(url)
    if (url === '/api/begin') return Response.json({ step: 8 * 1024 ** 2, session: 'demo' })
    if (url === '/api/chunk') return Response.json({ file: 'files/demo' })
    if (url === '/api/submit') {
      sent++
      if (sent === 2) return Response.json({ state: 'running', id: 'second' })
      return ready('內容' + sent)
    }
    if (url === '/api/poll') {
      assert.equal(JSON.parse(String(init.body)).id, 'second')
      assert.equal(sent, 2)
      return Response.json({ state: 'failed', message: '雲端處理逾時' })
    }
    throw Error('不該執行 ' + url)
  })
  const visible: { active: number; failed?: string }[] = []
  const run = (record: import('../src/model.ts').Memo) => retryFailed(
    record, voice, 'test', '', () => {}, async (j) => {
      if (j.slices?.[1].task) saved.push(j.slices[1].task)
      return j
    }, {
      cooldownMs: 0,
      onSlices: (slices, active) => visible.push({ active, failed: slices[1].failure }),
    },
  )
  const stopped = await run(m)
  assert.deepEqual(visible.at(-1), { active: -1, failed: '雲端處理逾時' })
  assert.ok(visible.every(s => s.active < 2))
  assert.deepEqual(saved, ['second'])
  assert.equal(sent, 2)
  assert.equal(calls.at(-1), '/api/poll')
  assert.deepEqual(sliceSummary(stopped.slices),
    { ready: 1, failed: 1, pending: 2, running: 0, total: 4 })
  assert.match(stopped.warning, /雲端處理逾時/)
  assert.equal(await maybeAutoSummarize(stopped, 'test', ''), stopped)
  stopped.parts[0].words = '校正後'
  const finished = await run(JSON.parse(JSON.stringify(stopped)))
  assert.equal(sent, 5)
  assert.equal(finished.slices, undefined)
  assert.deepEqual(finished.parts.map(p => p.words), ['校正後', '內容3', '內容4', '內容5'])
})

test('只重試中間一段時，不能把整份錄音或其後所有內容送出去', async () => {
  for await (const clip of split(voice, [{ start: 1, end: 2 }], 5.515)) {
    assert.ok(clip.blob.size < voice.size)
    const input = new Input({ source: new BlobSource(clip.blob), formats: [MP4] })
    assert.ok(Math.abs(await input.computeDuration() + clip.offset - 2) < .14)
    input.dispose()
  }
})

test('查詢斷線只保留工作編號。取得不完整回覆時保留文字並停在原段', async (t) => {
  const m = {
    ...newMemo(voice, 5.515), mode: 'transcribe' as const,
    slices: [{ start: 0, end: 2, offset: 0, task: 'one' }, { start: 2, end: 5.515, offset: 2 }],
  }
  let attempts = 0
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, '/api/poll')
    if (!attempts++) throw TypeError('offline')
    return Response.json({ state: 'ready', incomplete: true, raw: '[00:00] 部分文字' })
  })
  await assert.rejects(poll(m, 'test'), /offline/)
  const running = await retryFailed(m, voice, 'test', '', () => {}, async j => j)
  assert.equal(running.slices?.[0].task, 'one')
  assert.equal(attempts, 1)
  const paused = await poll(running, 'test')
  assert.equal(paused.parts[0].words, '部分文字')
  assert.equal(sliceSummary(paused.slices).failed, 1)
  assert.equal(sliceSummary(paused.slices).pending, 1)
})

test('段落間隔只有六個停靠點，從開始上傳起算，已耗時間不重算', async (t) => {
  const { INTERVALS, validInterval } = await import('../src/model.ts')
  assert.deepEqual([...INTERVALS], [0, 10, 15, 30, 50, 65])
  for (const n of INTERVALS) assert.equal(validInterval(n), n)
  assert.equal(validInterval(22), 65)
  let clock = 1000
  const starts: number[] = []
  const countdown: string[] = []
  t.mock.method(Date, 'now', () => clock)
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/begin') {
      starts.push(clock)
      return Response.json({ step: 8 * 1024 ** 2, session: 'demo' })
    }
    if (url === '/api/chunk') return Response.json({ file: 'files/demo' })
    clock += starts.length === 1 ? 40000 : 80000
    return Response.json({ state: 'ready', raw: '[00:00] 文字' })
  })
  const m = { ...newMemo(voice, 5.515), slices: [
    { start: 0, end: 1, offset: 0 },
    { start: 1, end: 3, offset: 1 },
    { start: 3, end: 5.515, offset: 3 },
  ] }
  await retryFailed(m, voice, 'test', '', () => {}, async j => j, {
    mode: 'transcribe', cooldownMs: 65000,
    onStatus(label) {
      if (label.includes('再等')) {
        countdown.push(label)
        clock += 25000
      }
    },
  })
  assert.equal(countdown.length, 1)
  assert.match(countdown[0], /再等 25 秒/)
  assert.deepEqual(starts, [1000, 66000, 146000])
})
