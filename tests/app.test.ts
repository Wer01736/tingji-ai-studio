import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { once } from 'node:events'
import { api } from '../server/gemini.mjs'
import { parseOutput, newMemo, sampleText, stamp } from '../src/model.ts'
import { build, archive } from '../src/exports.ts'
const bytes = readFileSync('public/sample.m4a')
const file = new File([new Uint8Array(bytes)], '範例.m4a', {
  type: 'audio/mp4',
})
const memo = {
  ...newMemo(file, 5.515, true),
  ...parseOutput(sampleText, 5.515),
}
test('逐字稿保留時間、續行及長音檔時分秒', () => {
  assert.equal(memo.parts.length, 3)
  assert.equal(memo.parts[1].start, 2)
  assert.ok(memo.done)
  assert.equal(stamp(3603), '01:00:03')
  assert.equal(
    parseOutput(sampleText.replace('ten.', 'ten.\n補充'), 6).parts[0].words,
    'The meeting starts at ten.\n補充',
  )
  assert.equal(
    parseOutput(sampleText.replace('[00:00:04]', '[01:30:04]'), 5410).parts[2]
      .start,
    5404,
  )
})
test('缺尾、空白、非遞增標記與空結果', () => {
  for (const bad of [
    sampleText.replace('<<<END>>>', ''),
    sampleText.replace('[00:00:04]', '[00:00:01]'),
    sampleText.replace('[00:00:04]', '[00:00:92]'),
    'test',
  ]) {
    assert.ok(parseOutput(bad, 7).warning)
  }
  assert.ok(parseOutput(sampleText, 3600).warning)
  assert.throws(() => parseOutput('', 6))
  assert.throws(() => newMemo(file, 0))
  assert.equal(newMemo(file, 7300).duration, 7300)
})
test('七種複選、原始檔內容、繁中 TXT 和 ZIP', async () => {
  for (let i = 1; i <= 7; i++) {
    const { files, text } = build(memo, file, {
      notes: !!(i & 1),
      words: !!(i & 2),
      audio: !!(i & 4),
    })
    assert.equal(files.length, (i & 3 ? 1 : 0) + (i & 4 ? 1 : 0))
    assert.equal(text.includes('負責人'), !!(i & 1))
    assert.equal(text.includes('[00:02]'), !!(i & 2))
    if (i & 4)
      assert.deepEqual(Buffer.from(await files.at(-1)!.arrayBuffer()), bytes)
    if (i & 3)
      assert.equal(
        Buffer.from(await files[0].arrayBuffer()).readUIntBE(0, 3),
        0xefbbbf,
      )
    if (i === 7)
      assert.equal(
        Buffer.from(
          await (await archive(files, 'test')).arrayBuffer(),
        ).readUInt32LE(0),
        0x04034b50,
      )
  }
})
test('匯出 .markdown 檔名、格式、無 BOM、MIME 與音檔 ZIP 打包', async () => {
  const both = build(memo, file, {
    notes: true,
    words: true,
    audio: false,
    format: 'markdown',
  })
  assert.equal(both.files.length, 1)
  assert.match(both.files[0].name, /\.markdown$/)
  assert.equal(both.files[0].type, 'text/markdown')
  const raw = Buffer.from(await both.files[0].arrayBuffer())
  assert.notEqual(raw.readUIntBE(0, 3), 0xefbbbf)
  const content = raw.toString('utf8')
  assert.match(content, /^# 範例・週五報告\n/)
  assert.match(content, /## 會議統整/)
  assert.match(content, /## 完整逐字稿/)
  assert.match(content, /\*\*\[00:02\]\*\* Please send the report on Friday\./)

  const withAudio = build(memo, file, {
    notes: true,
    words: true,
    audio: true,
    format: 'markdown',
  })
  assert.equal(withAudio.files.length, 2)
  assert.match(withAudio.files[0].name, /\.markdown$/)
  assert.deepEqual(Buffer.from(await withAudio.files[1].arrayBuffer()), bytes)
  const zip = await archive(withAudio.files, 'md-test')
  assert.equal(Buffer.from(await zip.arrayBuffer()).readUInt32LE(0), 0x04034b50)
})
test('同源伺服器、分段上傳、詞庫、背景收件、配額錯誤及金鑰隔離', async () => {
  const real = globalThis.fetch
  const server = createServer((req, res) => api(req, res, () => res.end()))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error()
  const host = 'http://127.0.0.1:' + address.port + '/api/'
  const key = 'fixture-' + crypto.randomUUID()
  const origin = 'https://generativelanguage.googleapis.com'
  const session =
    origin + '/upload/v1beta/files?upload_id=test&upload_protocol=resumable'
  let count = 0,
    quota = false
  const post = async (op: string, body: BodyInit, extra = {}) => {
    const r = await real(host + op, {
      method: 'POST',
      headers: { 'X-Tingji-Key': key, 'X-Tingji': '1', ...extra },
      body,
    })
    const raw = await r.text()
    assert.ok(!raw.includes(key))
    return { code: r.status, data: JSON.parse(raw) }
  }
  const upstream: typeof fetch = async (url, options) => {
    const path = String(url).slice(origin.length)
    assert.ok(String(url).startsWith(origin + '/'))
    count++
    const h = new Headers(options?.headers)
    if (String(url) === session) {
      assert.equal(h.get('x-goog-api-key'), null)
      assert.deepEqual(options?.body, bytes)
      assert.equal(h.get('x-goog-upload-command'), 'upload, finalize')
      return Response.json({ file: { name: 'files/unit' } })
    }
    assert.equal(h.get('x-goog-api-key'), key)
    if (path === '/upload/v1beta/files')
      return new Response(null, { headers: { 'X-Goog-Upload-URL': session } })
    if (path === '/v1beta/files/unit')
      return Response.json({ state: 'ACTIVE', uri: origin + path })
    assert.equal(h.get('api-revision'), '2026-05-20')
    if (path === '/v1beta/interactions') {
      const payload = JSON.parse(String(options?.body))
      assert.ok(payload.background && payload.store)
      assert.ok(payload.input[0].text.includes('聲學'))
      assert.equal(payload.input[1].mime_type, 'audio/m4a')
      return Response.json({ status: 'in_progress', id: 'job' })
    }
    if (path === '/v1beta/interactions/job') {
      if (quota)
        return Response.json({
          status: 'failed',
          errors: [{ code: 'RESOURCE_EXHAUSTED' }],
        })
      return Response.json({
        status: 'completed',
        steps: [
          { type: 'user_input', content: [{ type: 'text', text: 'omit' }] },
          {
            type: 'model_output',
            content: [{ type: 'text', text: sampleText }],
          },
        ],
      })
    }
    throw Error('unexpected request')
  }
  try {
    globalThis.fetch = upstream
    const meta = { mime: 'audio/m4a', size: file.size }
    const headers = {
      'X-Offset': '0',
      'X-Total': String(file.size),
      'X-Audio-Type': meta.mime,
      'X-Session-URL': session,
    }
    assert.equal((await post('begin', '{}', { 'X-Tingji-Key': '' })).code, 400)
    assert.equal(
      (
        await post('chunk', file, {
          ...headers,
          'X-Session-URL': 'https://example.org/',
        })
      ).code,
      400,
    )
    assert.equal(
      (await post('begin', JSON.stringify(meta))).data.session,
      session,
    )
    assert.equal((await post('chunk', file, headers)).data.file, 'files/unit')
    assert.equal(
      (
        await post(
          'submit',
          JSON.stringify({
            ...meta,
            file: 'files/unit',
            duration: 5.515,
            terms: '聲學',
          }),
        )
      ).data.id,
      'job',
    )
    assert.equal((await post('poll', '{"id":"job"}')).data.raw, sampleText)
    quota = true
    assert.match((await post('poll', '{"id":"job"}')).data.message, /額度/)
    assert.equal(count, 6)
  } finally {
    globalThis.fetch = real
    server.closeAllConnections()
    server.close()
  }
})
test('TXT 匯出在 stale 與 warning 時附帶核對提示，且保留原檔名對應', async () => {
  const sameDateFile = new File([new Uint8Array(bytes)], '20261230.m4a', {
    type: 'audio/mp4',
  })
  const sameMemo = {
    ...newMemo(sameDateFile, 5.515),
    ...parseOutput(sampleText, 5.515),
  }
  assert.equal(sameMemo.name, '20261230')
  assert.equal(
    build(sameMemo, sameDateFile, { notes: true, words: true, audio: false }).files[0].name,
    '20261230-匯總.txt',
  )
  assert.equal(
    build(sameMemo, sameDateFile, { notes: true, words: false, audio: false }).files[0].name,
    '20261230-會議統整.txt',
  )
  assert.equal(
    build(sameMemo, sameDateFile, { notes: false, words: true, audio: false }).files[0].name,
    '20261230-逐字稿.txt',
  )

  const flagged = { ...memo, stale: true, warning: '部分段落需核對' }
  const { text } = build(flagged, file, {
    notes: true,
    words: true,
    audio: false,
    format: 'txt',
  })
  assert.match(text, /【會議統整】\n※ 逐字稿有變更，請核對統整。/)
  assert.match(text, /【完整逐字稿】\n※ 部分內容待核對原音。/)
})
test('8 MiB 分段協商：2 MiB+2 單段送出、8 MiB+2 雙段正確送出且階段錯誤不外洩金鑰', async () => {
  const { submit, collect, sliceSummary } = await import('../src/gemini.ts')
  const real = globalThis.fetch
  const server = createServer((req, res) => api(req, res, () => res.end()))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error()
  const host = 'http://127.0.0.1:' + address.port + '/api/'
  const key = 'fixture-secret-' + crypto.randomUUID()
  const origin = 'https://generativelanguage.googleapis.com'
  const session =
    origin + '/upload/v1beta/files?upload_id=chunktest&upload_protocol=resumable'
  const receivedChunks: { size: number; command: string | null; offset: string | null }[] = []
  let failBegin = false
  const post = async (op: string, body: BodyInit, extra = {}) => {
    const r = await real(host + op, {
      method: 'POST',
      headers: { 'X-Tingji-Key': key, 'X-Tingji': '1', ...extra },
      body,
    })
    const raw = await r.text()
    assert.ok(!raw.includes(key))
    if (!r.ok) assert.ok(!raw.includes('upload_id=chunktest'))
    return { code: r.status, data: JSON.parse(raw) }
  }
  const upstream: typeof fetch = async (url, options) => {
    const h = new Headers(options?.headers)
    if (String(url) === origin + '/upload/v1beta/files') {
      if (failBegin)
        return Response.json(
          { error: { status: 'INVALID_ARGUMENT', message: 'secret=' + key } },
          { status: 400 },
        )
      return new Response(null, {
        headers: {
          'X-Goog-Upload-URL': session,
          'X-Goog-Upload-Chunk-Granularity': '8388608',
        },
      })
    }
    if (String(url) === session) {
      const len = Buffer.byteLength(options?.body as Uint8Array)
      receivedChunks.push({
        size: len,
        command: h.get('x-goog-upload-command'),
        offset: h.get('x-goog-upload-offset'),
      })
      if (h.get('x-goog-upload-command') === 'upload, finalize')
        return Response.json({ file: { name: 'files/chunked' } })
      return new Response(null, { status: 200 })
    }
    if (String(url) === origin + '/v1beta/files/chunked')
      return Response.json({ state: 'ACTIVE', uri: origin + '/v1beta/files/chunked' })
    if (String(url) === origin + '/v1beta/interactions')
      return Response.json({ status: 'failed', errors: [{ code: 'RESOURCE_EXHAUSTED' }] })
    throw Error('unexpected upstream call: ' + String(url))
  }
  try {
    globalThis.fetch = upstream
    // 1. 2 MiB + 2 bytes uploads in ONE single chunk
    const twoPlus = new Uint8Array(2 * 1024 * 1024 + 2)
    const begin1 = await post(
      'begin',
      JSON.stringify({ mime: 'audio/wav', size: twoPlus.length }),
    )
    assert.equal(begin1.code, 200)
    assert.equal(begin1.data.step, 8388608)
    const res1 = await post('chunk', twoPlus, {
      'X-Session-URL': session,
      'X-Offset': '0',
      'X-Total': String(twoPlus.length),
      'X-Chunk-Size': String(begin1.data.step),
      'X-Audio-Type': 'audio/wav',
    })
    assert.equal(res1.data.file, 'files/chunked')
    assert.equal(receivedChunks.length, 1)
    assert.equal(receivedChunks[0].command, 'upload, finalize')

    // 2. 8 MiB + 2 bytes uploads in TWO chunks (8 MiB + 2 bytes)
    receivedChunks.length = 0
    const eightPlus = new Uint8Array(8 * 1024 * 1024 + 2)
    const c1 = await post('chunk', eightPlus.slice(0, 8388608), {
      'X-Session-URL': session,
      'X-Offset': '0',
      'X-Total': String(eightPlus.length),
      'X-Chunk-Size': '8388608',
      'X-Audio-Type': 'audio/wav',
    })
    assert.equal(c1.data.received, 8388608)
    const c2 = await post('chunk', eightPlus.slice(8388608), {
      'X-Session-URL': session,
      'X-Offset': '8388608',
      'X-Total': String(eightPlus.length),
      'X-Chunk-Size': '8388608',
      'X-Audio-Type': 'audio/wav',
    })
    assert.equal(c2.data.file, 'files/chunked')
    assert.deepEqual(receivedChunks, [
      { size: 8388608, command: 'upload', offset: '0' },
      { size: 2, command: 'upload, finalize', offset: '8388608' },
    ])

    // 3. Stage-aware safe error reporting never leaks key
    failBegin = true
    const errRes = await post(
      'begin',
      JSON.stringify({ mime: 'audio/m4a', size: 1024 }),
    )
    assert.equal(errRes.code, 400)
    assert.equal(errRes.data.stage, '初始化上傳')
    assert.equal(errRes.data.code, 'INVALID_ARGUMENT')
    assert.match(errRes.data.error, /初始化上傳.*INVALID_ARGUMENT/)

    // 4. submit() returns failed Memo on first-segment failure instead of throwing
    globalThis.fetch = async (url) => {
      if (String(url) === '/api/begin')
        return Response.json({ error: '初始化上傳：Google 未接受請求（400）。 [INVALID_ARGUMENT]' }, { status: 400 })
      throw Error('unexpected')
    }
    const failedMemo = await submit(
      newMemo(file, 5.515),
      file,
      key,
      '',
      () => {},
      async (m) => m,
    )
    assert.equal(failedMemo.phase, 'failed')
    assert.equal(failedMemo.slices?.length, 1)
    assert.match(failedMemo.warning, /00:00–00:05：初始化上傳/)

    // 5. collect() accurately distinguishes ready / running / failed / pending
    const mixed = collect(newMemo(file, 120), [
      { start: 0, end: 30, offset: 0, result: parseOutput(sampleText, 30) },
      { start: 30, end: 60, offset: 27, task: 't2' },
      { start: 60, end: 90, offset: 57, failure: '額度不足' },
      { start: 90, end: 120, offset: 87 },
    ])
    assert.equal(mixed.phase, 'running')
    assert.deepEqual(sliceSummary(mixed.slices), {
      ready: 1,
      running: 1,
      failed: 1,
      pending: 1,
      total: 4,
    })
    assert.match(mixed.warning, /01:00–01:30：額度不足/)
    assert.match(mixed.warning, /1 段尚未送出/)
  } finally {
    globalThis.fetch = real
    server.closeAllConnections()
    server.close()
  }
})
test('兩小時 token 估算與 /api/consolidate 純文字整合路由', async () => {
  const { estimateQuota } = await import('../src/model.ts')
  const paced = estimateQuota(7200, 0, true)
  const unpaced = estimateQuota(7200, 0, false)
  assert.equal(paced.segments, 8)
  assert.equal(paced.audioTokens, 230400)
  assert.equal(paced.tokensPerSegment, 28800)
  assert.equal(paced.estMinutes, 30)
  assert.ok(paced.estMinutesLow > unpaced.estMinutesLow)

  const quotaMod = await import('../src/quota.ts')
  // Winter (PST = UTC-8): 2026-12-30T10:00:00Z is 2026-12-30 02:00 PT -> next reset 2026-12-31T08:00:00Z
  const winter = new Date('2026-12-30T10:00:00Z')
  assert.equal(quotaMod.getPtDayKey(winter), '2026-12-30')
  assert.equal(
    quotaMod.nextPtReset(winter).toISOString(),
    '2026-12-31T08:00:00.000Z',
  )
  // Summer (PDT = UTC-7): 2026-07-15T10:00:00Z is 2026-07-15 03:00 PT -> next reset 2026-07-16T07:00:00Z
  const summer = new Date('2026-07-15T10:00:00Z')
  assert.equal(
    quotaMod.nextPtReset(summer).toISOString(),
    '2026-07-16T07:00:00.000Z',
  )
  // Quota error detection
  assert.equal(quotaMod.isQuotaMessage('Gemini 額度不足 [RESOURCE_EXHAUSTED]'), true)
  assert.equal(quotaMod.isQuotaMessage('無法解碼此音檔格式'), false)
  // Partial record preserves unfinished slices so Editor can resume remaining segments
  const { collect } = await import('../src/gemini.ts')
  const partial = collect(newMemo(file, 120), [
    { start: 0, end: 30, offset: 0, result: parseOutput(sampleText, 30) },
    { start: 30, end: 60, offset: 27, failure: 'Gemini 額度不足 [RESOURCE_EXHAUSTED]' },
    { start: 60, end: 90, offset: 57 },
  ])
  assert.equal(partial.phase, 'ready')
  assert.equal(partial.slices?.length, 3)
  assert.equal(quotaMod.isQuotaMessage(partial.warning), true)

  const real = globalThis.fetch
  const server = createServer((req, res) => api(req, res, () => res.end()))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error()
  const host = 'http://127.0.0.1:' + address.port + '/api/'
  const key = 'fixture-consolidate-' + crypto.randomUUID()
  const origin = 'https://generativelanguage.googleapis.com'
  globalThis.fetch = async (url, options) => {
    assert.equal(String(url), origin + '/v1beta/interactions')
    const payload = JSON.parse(String(options?.body))
    assert.equal(payload.input.length, 1)
    assert.equal(payload.input[0].type, 'text')
    assert.ok(payload.input[0].text.includes('【00:00–15:00】'))
    assert.ok(payload.input[0].text.includes('週五'))
    return Response.json({
      status: 'completed',
      steps: [
        {
          type: 'model_output',
          content: [{ type: 'text', text: '1. 會議主題\n季度檢討' }],
        },
      ],
    })
  }
  try {
    const empty = await real(host + 'consolidate', {
      method: 'POST',
      headers: {
        'X-Tingji': '1',
        'X-Tingji-Key': key,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ notes: '   ', terms: '' }),
    })
    assert.equal(empty.status, 400)

    const ok = await real(host + 'consolidate', {
      method: 'POST',
      headers: {
        'X-Tingji': '1',
        'X-Tingji-Key': key,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        notes: '【00:00–15:00】\n請於週五確認。',
        terms: '聽記',
      }),
    })
    const raw = await ok.text()
    assert.equal(ok.status, 200)
    assert.ok(!raw.includes(key))
    const data = JSON.parse(raw)
    assert.equal(data.state, 'ready')
    assert.match(data.raw, /季度檢討/)
  } finally {
    globalThis.fetch = real
    server.closeAllConnections()
    server.close()
  }
})
test('四模式 allowlist、output_text 解析、純逐字解析、混用續跑與自動統整失敗保留', async () => {
  const { parseTranscriptOnly } = await import('../src/model.ts')
  const { maybeAutoSummarize, poll } = await import('../src/gemini.ts')
  const { MODEL_MODES } = await import('../server/prompt.mjs')

  // 1. parseTranscriptOnly: plain text with optional timestamps, notes empty
  const plain = parseTranscriptOnly(
    '[00:00] 早安，今天討論 V2。\n第二行無時間戳。\n[00:12]\nGood morning everyone.',
    30,
  )
  assert.equal(plain.notes, '')
  assert.equal(plain.done, true)
  assert.equal(plain.parts.length, 3)
  assert.equal(plain.parts[0].start, 0)
  assert.equal(plain.parts[1].start, undefined)
  assert.equal(plain.parts[2].start, 12)
  assert.equal(plain.parts[2].words, 'Good morning everyone.')
  assert.equal(parseTranscriptOnly(sampleText, 10).parts.length, 3)
  assert.ok(parseTranscriptOnly(sampleText, 10).notes.includes('會議重點'))

  // 2. Server allowlist, invalid mode rejection, output_text fallback, consolidate kind=transcript
  const real = globalThis.fetch
  const server = createServer((req, res) => api(req, res, () => res.end()))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error()
  const host = 'http://127.0.0.1:' + address.port + '/api/'
  const key = 'fixture-modes-' + crypto.randomUUID()
  const origin = 'https://generativelanguage.googleapis.com'
  const seen: { model: string; text: string }[] = []
  let outputTextMode = false

  globalThis.fetch = async (url, options) => {
    const path = String(url).slice(origin.length)
    if (path === '/v1beta/files/m')
      return Response.json({ state: 'ACTIVE', uri: origin + path })
    if (path === '/v1beta/interactions') {
      const payload = JSON.parse(String(options?.body))
      seen.push({ model: payload.model, text: payload.input[0].text })
      return Response.json({ status: 'in_progress', id: 'job-m' })
    }
    if (path === '/v1beta/interactions/job-m') {
      if (outputTextMode)
        return Response.json({
          status: 'completed',
          output_text: '[00:00] 测试 output_text 栏位，应该是繁体中文。',
        })
      return Response.json({
        status: 'completed',
        steps: [
          {
            type: 'model_output',
            content: [{ type: 'text', text: '[00:00] 你好，这是逐字测试。' }],
          },
        ],
      })
    }
    throw Error('unexpected upstream call: ' + path)
  }

  const post = async (op: string, body: object) => {
    const r = await real(host + op, {
      method: 'POST',
      headers: {
        'X-Tingji': '1',
        'X-Tingji-Key': key,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })
    return { code: r.status, data: await r.json() }
  }

  try {
    for (const mode of ['transcribe', 'lite', 'flash', 'helium'] as const) {
      const r = await post('submit', {
        file: 'files/m',
        mime: 'audio/m4a',
        duration: 10,
        terms: '聽記',
        mode,
      })
      assert.equal(r.code, 200)
      assert.equal(r.data.state, 'running')
    }
    assert.deepEqual(
      seen.map((x) => x.model),
      [
        MODEL_MODES.transcribe,
        MODEL_MODES.lite,
        MODEL_MODES.flash,
        MODEL_MODES.helium,
      ],
    )
    assert.ok(!seen[0].text.includes('<<<NOTES>>>'))
    assert.ok(seen[0].text.includes('正體中文'))
    assert.ok(seen[1].text.includes('<<<NOTES>>>'))
    assert.ok(seen[1].text.includes('正體中文'))

    const badMode = await post('submit', {
      file: 'files/m',
      mime: 'audio/m4a',
      duration: 10,
      terms: '',
      mode: 'evil',
    })
    assert.equal(badMode.code, 400)

    outputTextMode = true
    const polled = await post('poll', { id: 'job-m' })
    assert.equal(polled.code, 200)
    assert.equal(polled.data.raw, '[00:00] 測試 output_text 欄位，應該是繁體中文。')

    seen.length = 0
    const cons = await post('consolidate', {
      notes: '[00:00] 討論下週發布。',
      terms: '聽記',
      kind: 'transcript',
    })
    assert.equal(cons.code, 200)
    assert.equal(seen[0].model, MODEL_MODES.flash)
    assert.ok(seen[0].text.includes('【完整逐字稿原文】'))
    assert.ok(seen[0].text.includes('推測語氣不得升格為期限或決議'))
    assert.ok(seen[0].text.includes('30000 天內'))

    // Custom prompt + engineering glossary tests
    seen.length = 0
    const customSub = await post('submit', {
      file: 'files/m',
      mime: 'audio/m4a',
      duration: 10,
      terms: '10 噸\n有粗有細',
      mode: 'flash',
      customPrompt: '請先列出工地尺寸與公差條件，再條列待辦。',
    })
    assert.equal(customSub.code, 200)
    assert.ok(seen[0].text.includes('請先列出工地尺寸與公差條件'))
    assert.ok(seen[0].text.includes('<<<WORDS>>>'))
    assert.ok(seen[0].text.includes('<<<END_WORDS>>>'))
    assert.ok(seen[0].text.includes('<<<NOTES>>>'))
    assert.ok(seen[0].text.includes('<<<END>>>'))
    assert.ok(seen[0].text.includes('否定詞絕對保留'))

    const tooLongPrompt = await post('consolidate', {
      notes: '[00:00] 討論。',
      terms: '',
      customPrompt: 'x'.repeat(4001),
    })
    assert.equal(tooLongPrompt.code, 400)

    // 3. Mixed-mode poll() parses each slice with its own taskMode
    globalThis.fetch = async (url, options) => {
      const body = JSON.parse(String(options?.body))
      if (String(url) === '/api/poll') {
        return Response.json({
          state: 'ready',
          raw: body.id === 't-trans' ? '[00:00] 第一段純逐字。' : sampleText,
        })
      }
      if (String(url) === '/api/consolidate') {
        return Response.json(
          { error: '整合統整：Gemini 額度不足 [RESOURCE_EXHAUSTED]' },
          { status: 429 },
        )
      }
      throw Error('unexpected fetch: ' + String(url))
    }
    const mixedJob = {
      ...newMemo(file, 60),
      phase: 'running' as const,
      mode: 'lite' as const,
      slices: [
        {
          start: 0,
          end: 30,
          offset: 0,
          task: 't-trans',
          taskMode: 'transcribe' as const,
        },
        {
          start: 30,
          end: 60,
          offset: 27,
          task: 't-flash',
          taskMode: 'flash' as const,
        },
      ],
    }
    const doneMixed = await poll(mixedJob, key)
    assert.equal(doneMixed.phase, 'ready')
    assert.equal(doneMixed.parts[0].words, '第一段純逐字。')
    assert.ok(doneMixed.notes.includes('會議重點'))

    // 4. maybeAutoSummarize keeps transcript intact and adds retry hint when quota fails
    const transReady = {
      ...newMemo(file, 20),
      phase: 'ready' as const,
      mode: 'transcribe' as const,
      parts: [{ start: 0, words: '完整逐字稿不得遺失。' }],
      notes: '',
      warning: '',
    }
    const fallback = await maybeAutoSummarize(transReady, key, '')
    assert.equal(fallback.parts[0].words, '完整逐字稿不得遺失。')
    assert.equal(fallback.notes, '')
    assert.match(fallback.warning, /自動統整未完成/)
    assert.match(fallback.warning, /產生全篇統整/)
  } finally {
    globalThis.fetch = real
    server.closeAllConnections()
    server.close()
  }
})
test('Google Drive 聽記資料夾建立、說明檔自動建立、音檔篩選、上傳、紀錄同步與 401 偵測', async () => {
  const drive = await import('../src/drive.ts')
  assert.equal(drive.DRIVE_FOLDER_NAME, '聽記')
  assert.equal(drive.DRIVE_SYNC_FOLDER_NAME, '系統同步資料（請勿手動刪除）')
  assert.equal(
    drive.isSupportedDriveAudio({
      name: 'meeting.m4a',
      mimeType: 'application/octet-stream',
    }),
    true,
  )
  assert.equal(
    drive.isSupportedDriveAudio({ name: 'notes.pdf', mimeType: 'application/pdf' }),
    false,
  )

  const real = globalThis.fetch
  const createdFolders: { name: string; description?: string }[] = []
  const uploadedPayloads: string[] = []
  let uploadedMethod = ''
  let force401 = false
  let patched = false
  let synced: typeof memo | undefined

  globalThis.fetch = async (url, init) => {
    const u = String(url)
    const h = new Headers(init?.headers)
    assert.equal(h.get('authorization'), 'Bearer test-drive-token')
    if (force401) return new Response(null, { status: 401 })
    if (u.includes('/drive/v3/files?') && (!init?.method || init.method === 'GET')) {
      const qs = new URL(u).searchParams.get('q') || ''
      if (qs.includes('.tingji.json')) return Response.json({
        files: synced ? [{ id: 'up-1', name: synced.id + '.tingji.json' }] : [],
      })
      if (
        qs.includes('application/vnd.google-apps.folder') ||
        qs.includes('00_')
      ) {
        return Response.json({ files: [] })
      }
      return Response.json({
        files: [
          {
            id: 'a1',
            name: '週會.m4a',
            mimeType: 'audio/mp4',
            size: '1024',
            modifiedTime: '2026-12-30T00:00:00Z',
          },
          {
            id: 'sub1',
            name: drive.DRIVE_SYNC_FOLDER_NAME,
            mimeType: 'application/vnd.google-apps.folder',
          },
          {
            id: 'readme1',
            name: '00_聽記資料夾說明（可放心保留）.txt',
            mimeType: 'text/plain',
          },
          {
            id: 'doc1',
            name: '講義.pdf',
            mimeType: 'application/pdf',
          },
        ],
      })
    }
    if (u.includes('/drive/v3/files/up-1?alt=media') && !u.includes('/upload/')) {
      return Response.json(synced)
    }
    if (u.includes('/upload/drive/v3/files/up-1?') && init?.method === 'PATCH') {
      patched = true
      synced = JSON.parse(await (init.body as Blob).text())
      return Response.json({ id: 'up-1' })
    }
    if (u.includes('/upload/drive/v3/files?') && init?.method === 'POST') {
      uploadedMethod = 'POST'
      if (init?.body instanceof Blob) {
        const body = await init.body.text()
        uploadedPayloads.push(body)
        if (body.includes('.tingji.json')) {
          const sections = body.split('\r\n\r\n')
          synced = JSON.parse(sections[2].split('\r\n')[0])
        }
      }
      return Response.json({
        id: 'up-1',
        name: 'uploaded',
        webViewLink: 'https://drive.google.com/file/d/up-1/view',
      })
    }
    if (u.includes('/drive/v3/files?') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body))
      createdFolders.push({ name: body.name, description: body.description })
      return Response.json({
        id: 'folder-' + createdFolders.length,
        name: body.name,
        webViewLink: 'https://drive.google.com/drive/folders/folder-' + createdFolders.length,
      })
    }
    throw Error('unexpected drive fetch: ' + u)
  }

  try {
    drive.clearDriveFolderCache()
    const folders = await drive.ensureDriveFolders('test-drive-token', 'u1')
    assert.deepEqual(
      createdFolders.map((f) => f.name),
      ['聽記', '系統同步資料（請勿手動刪除）'],
    )
    assert.ok(createdFolders[0].description?.includes('聽記'))
    assert.ok(createdFolders[1].description?.includes('跨裝置同步'))
    assert.equal(folders.root.id, 'folder-1')
    assert.equal(folders.sync.id, 'folder-2')
    assert.equal(uploadedPayloads.length, 2)
    assert.ok(uploadedPayloads[0].includes('00_聽記資料夾說明（可放心保留）.txt'))
    assert.ok(uploadedPayloads[1].includes('00_此資料夾用途說明（請勿手動刪除）.txt'))

    const audioItems = await drive.listDriveAudioFiles(
      'test-drive-token',
      folders.root.id,
    )
    assert.equal(audioItems.length, 1)
    assert.equal(audioItems[0].name, '週會.m4a')

    const up = await drive.uploadFileToDriveFolder(
      'test-drive-token',
      folders.root.id,
      new File(['hello'], '紀錄.txt', { type: 'text/plain' }),
    )
    assert.equal(uploadedMethod, 'POST')
    assert.equal(up.id, 'up-1')

    const syncId1 = await drive.syncMemoToDrive(
      'test-drive-token',
      folders.sync.id,
      memo,
    )
    assert.equal(syncId1, 'up-1')
    const syncId2 = await drive.syncMemoToDrive(
      'test-drive-token',
      folders.sync.id,
      { ...memo, driveSyncId: syncId1 },
      { ...memo, driveSyncId: syncId1 },
    )
    assert.equal(syncId2, 'up-1')
    assert.equal(patched, true)

    force401 = true
    await assert.rejects(
      () => drive.listDriveAudioFiles('test-drive-token', folders.root.id),
      drive.DriveAuthError,
    )
  } finally {
    drive.clearDriveFolderCache()
    globalThis.fetch = real
  }
})
test('工程預設詞庫、Prompt 自訂與 Drive 常用詞庫.txt 自動讀取', async () => {
  const prompts = await import('../src/prompts.ts')
  assert.ok(prompts.DEFAULT_ENGINEERING_TERMS.includes('噸'))
  assert.ok(prompts.DEFAULT_ENGINEERING_TERMS.includes('30 天內'))
  assert.ok(prompts.DEFAULT_USER_PROMPT.includes('工程師'))

  const merged = prompts.mergeTerms('噸\nPSI', 'PSI\n施工圖\n  \n  抗壓強度  ')
  assert.equal(merged, '噸\nPSI\n施工圖\n抗壓強度')

  prompts.saveTerms('自訂廠牌\n10 噸')
  assert.equal(prompts.getTerms(), '自訂廠牌\n10 噸')
  prompts.resetTerms()
  assert.equal(prompts.getTerms(), prompts.DEFAULT_ENGINEERING_TERMS)

  prompts.saveCustomPrompt('僅保留工項清單與驗收條件')
  assert.equal(prompts.getCustomPrompt(), '僅保留工項清單與驗收條件')
  assert.equal(prompts.hasCustomPromptOverride(), true)
  prompts.resetCustomPrompt()
  assert.equal(prompts.getCustomPrompt(), prompts.DEFAULT_USER_PROMPT)
  assert.equal(prompts.hasCustomPromptOverride(), false)

  const drive = await import('../src/drive.ts')
  const real = globalThis.fetch
  let hasGlossary = true
  globalThis.fetch = async (url) => {
    const u = String(url)
    if (u.includes('/drive/v3/files?')) {
      return Response.json({
        files: hasGlossary ? [{ id: 'gloss-1', name: drive.DRIVE_GLOSSARY_FILENAME }] : [],
      })
    }
    if (u.includes('/drive/v3/files/gloss-1?alt=media')) {
      return new Response('\uFEFF實支規格\n10 噸\n鋼筋號數')
    }
    throw Error('unexpected glossary fetch: ' + u)
  }
  try {
    const loaded = await drive.readDriveGlossaryFile('tok', 'root-1')
    assert.equal(loaded, '實支規格\n10 噸\n鋼筋號數')
    hasGlossary = false
    assert.equal(await drive.readDriveGlossaryFile('tok', 'root-1'), '')
  } finally {
    globalThis.fetch = real
  }
})
