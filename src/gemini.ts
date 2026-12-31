import {
  merge,
  plan,
  parseOutput,
  parseTranscriptOnly,
  stamp,
  type Memo,
  type ModelMode,
  type Slice,
} from './model'
type Reply =
  | { state: 'preparing' }
  | { state: 'ready'; raw: string; incomplete?: boolean }
  | { state: 'running'; id: string }
  | { state: 'failed'; message: string }
export function sliceSummary(slices: Slice[] = []) {
  const ready = slices.filter((s) => !!s.result).length
  const running = slices.filter((s) => !s.result && !!s.task).length
  const failed = slices.filter((s) => !s.result && !s.task && !!s.failure).length
  const pending = slices.filter((s) => !s.result && !s.task && !s.failure).length
  return { ready, running, failed, pending, total: slices.length }
}
async function post<T>(
  op: string,
  key: string,
  body: object,
  headers: Record<string, string> = {},
): Promise<T> {
  const r = await fetch('/api/' + op, {
    method: 'POST',
    headers: {
      'X-Tingji': '1',
      'X-Tingji-Key': key,
      'Content-Type':
        body instanceof Blob ? 'application/octet-stream' : 'application/json',
      ...headers,
    },
    body: body instanceof Blob ? body : JSON.stringify(body),
    cache: 'no-store',
    redirect: 'error',
    credentials: 'same-origin',
    signal: AbortSignal.timeout(100000),
  })
  const data = await r.json().catch(() => null)
  if (!data || !r.ok)
    throw Error(data?.error || '無法連線到聽記伺服器。請確認已啟用 Node 後端。')
  return data
}
async function sendClip(
  j: Memo,
  f: Blob,
  part: Slice,
  key: string,
  terms: string,
  progress: (n: number) => void,
  mode: ModelMode,
  customPrompt?: string,
) {
  const { step, session } = await post<{ step: number; session: string }>(
    'begin',
    key,
    { size: f.size, mime: j.mime },
  )
  if (!step || !session) throw Error('初始化上傳：上傳初始化失敗。')
  let file = ''
  for (let pos = 0; pos < f.size; pos += step) {
    const end = Math.min(pos + step, f.size)
    const r = await post<{ file?: string }>('chunk', key, f.slice(pos, end), {
      'X-Session-URL': session,
      'X-Offset': String(pos),
      'X-Total': String(f.size),
      'X-Chunk-Size': String(step),
      'X-Audio-Type': j.mime,
    })
    progress(end / f.size)
    file = r.file || ''
  }
  if (!file) throw Error('上傳分段：尚未收到錄音編號。')
  for (let n = 0; n < 60; n++) {
    const r = await post<Reply>('submit', key, {
      file,
      mime: j.mime,
      duration: part.end - part.offset,
      context: part.start - part.offset,
      terms,
      mode,
      ...(customPrompt !== undefined ? { customPrompt } : {}),
    })
    if (r.state !== 'preparing') return r
    await new Promise((resolve) => setTimeout(resolve, 2500))
  }
  throw Error('確認檔案：Google 處理音檔逾時，尚未送出辨識。')
}
function received(part: Slice, reply: Reply, mode?: ModelMode): Slice {
  const activeMode = mode || part.taskMode || 'flash'
  const s = { ...part, task: undefined, failure: undefined } as Slice
  if (reply.state === 'running')
    return { ...s, task: reply.id, taskMode: activeMode }
  if (reply.state === 'ready') {
    try {
      const result =
        activeMode === 'transcribe'
          ? parseTranscriptOnly(reply.raw, s.end - s.offset, reply.incomplete)
          : parseOutput(
              reply.raw,
              s.end - s.offset,
              reply.incomplete,
              s.offset,
            )
      return { ...s, taskMode: activeMode, result }
    } catch {
      return { ...s, taskMode: activeMode, failure: '無法讀取這段文字。' }
    }
  }
  return {
    ...s,
    taskMode: activeMode,
    failure: reply.state === 'failed' ? reply.message : '未收到轉寫。',
  }
}
function failureLines(slices: Slice[]): string[] {
  return slices
    .filter((s) => !s.result && !s.task && !!s.failure)
    .map((s) => stamp(s.start) + '–' + stamp(s.end) + '：' + s.failure)
}
export function collect(m: Memo, slices: Slice[]): Memo {
  const counts = sliceSummary(slices)
  const base = { ...m, task: undefined, slices }
  if (counts.running > 0) {
    const alerts = failureLines(slices)
    if (counts.pending > 0) alerts.push(counts.pending + ' 段尚未送出。')
    return {
      ...base,
      phase: 'running',
      warning: alerts.join('\n'),
    }
  }
  const merged = merge(slices)
  if (counts.ready > 0) {
    return {
      ...base,
      ...merged,
      slices: counts.failed > 0 || counts.pending > 0 ? slices : undefined,
      phase: 'ready',
    }
  }
  const alerts = failureLines(slices)
  if (counts.pending > 0) alerts.push(counts.pending + ' 段尚未送出。')
  return {
    ...base,
    ...merged,
    warning: alerts.join('\n') || merged.warning,
    slices,
    phase: 'failed',
  }
}
export type RunOptions = {
  mode?: ModelMode
  cooldownMs?: number
  customPrompt?: string
  onStatus?: (label: string) => void
}
async function waitCooldown(
  targetTime: number,
  labelPrefix: string,
  onStatus?: (label: string) => void,
) {
  while (Date.now() < targetTime) {
    const left = Math.ceil((targetTime - Date.now()) / 1000)
    onStatus?.(labelPrefix + ' · 冷卻等待 ' + left + ' 秒後送出')
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(1000, Math.max(50, targetTime - Date.now()))),
    )
  }
}
async function runPendingSlices(
  m: Memo,
  f: Blob,
  initialSlices: Slice[],
  key: string,
  terms: string,
  progress: (n: number) => void,
  checkpoint: (m: Memo) => Promise<Memo>,
  options: RunOptions = {},
) {
  const mode: ModelMode = options.mode || m.mode || 'flash'
  const cooldownMs = Math.max(0, options.cooldownMs || 0)
  const onStatus = options.onStatus
  const slices = initialSlices.map((s) => ({ ...s }))
  const todo = slices
    .map((s, idx) => (!s.result && !s.task ? idx : -1))
    .filter((idx) => idx >= 0)
  if (!todo.length) return collect({ ...m, mode }, slices)
  const windows = slices.map(({ start, end }) => ({ start, end }))
  const sourceFile =
    f instanceof File
      ? f
      : new File([f], m.filename || 'audio.m4a', { type: m.mime })
  const todoWindows = todo.map((i) => windows[i])
  const clips =
    windows.length === 1
      ? (async function* () {
          yield { blob: sourceFile, offset: 0 }
        })()
      : (await import('./split')).split(sourceFile, todoWindows)
  let n = 0
  let lastSubmitAt = 0
  for await (const clip of clips) {
    const i = todo[n]
    const label = '第 ' + (i + 1) + ' / ' + windows.length + ' 段'
    if (n > 0 && cooldownMs > 0 && lastSubmitAt > 0) {
      await waitCooldown(lastSubmitAt + cooldownMs, label, onStatus)
    }
    progress(n / todo.length)
    onStatus?.(label + ' · 上傳中')
    const part: Slice = {
      ...slices[i],
      offset: clip.offset,
      failure: undefined,
      task: undefined,
      taskMode: mode,
    }
    try {
      lastSubmitAt = Date.now()
      const reply = await sendClip(
        m,
        clip.blob,
        part,
        key,
        terms,
        (p) => {
          progress((n + p) / todo.length)
          onStatus?.(
            p < 1
              ? label + ' · 上傳 ' + Math.floor(p * 100) + '%'
              : label + ' · 送出轉寫中',
          )
        },
        mode,
        options.customPrompt,
      )
      slices[i] = received(part, reply, mode)
      n++
      if (n < todo.length) {
        m = await checkpoint(collect({ ...m, mode }, [...slices]))
        if (reply.state === 'failed') break
      }
    } catch (e) {
      slices[i] = {
        ...part,
        failure: e instanceof Error ? e.message : '無法確認送件，請檢查用量。',
      }
      break
    }
  }
  return collect({ ...m, mode }, slices)
}
export async function submit(
  m: Memo,
  f: File,
  key: string,
  terms: string,
  progress: (n: number) => void,
  checkpoint: (m: Memo) => Promise<Memo>,
  options?: RunOptions,
) {
  const windows = plan(m.duration, f.size)
  const slices: Slice[] = windows.map((w) => ({ ...w, offset: w.start }))
  return runPendingSlices(
    m,
    f,
    slices,
    key,
    terms,
    progress,
    checkpoint,
    options,
  )
}
export async function retryFailed(
  m: Memo,
  f: Blob,
  key: string,
  terms: string,
  progress: (n: number) => void,
  checkpoint: (m: Memo) => Promise<Memo>,
  options?: RunOptions,
) {
  const windows = plan(m.duration, f.size)
  const baseSlices: Slice[] =
    m.slices && m.slices.length
      ? m.slices
      : windows.map((w) => ({ ...w, offset: w.start }))
  return runPendingSlices(
    m,
    f,
    baseSlices,
    key,
    terms,
    progress,
    checkpoint,
    options,
  )
}
export async function consolidate(
  notes: string,
  key: string,
  terms: string,
  opts: { kind?: 'notes' | 'transcript'; mode?: ModelMode; customPrompt?: string } = {},
) {
  const trimmed = notes.trim().slice(0, 120000)
  if (!trimmed) throw Error('目前沒有可整合的會議內容。')
  let reply = await post<Reply>('consolidate', key, {
    notes: trimmed,
    terms,
    kind: opts.kind || 'notes',
    mode: opts.mode || 'flash',
    ...(opts.customPrompt !== undefined ? { customPrompt: opts.customPrompt } : {}),
  })
  for (let n = 0; n < 40 && reply.state === 'running'; n++) {
    await new Promise((resolve) => setTimeout(resolve, 2500))
    reply = await post<Reply>('poll', key, { id: reply.id })
  }
  if (reply.state === 'ready') return reply.raw.trim()
  if (reply.state === 'failed') throw Error(reply.message)
  throw Error('整合統整：雲端處理逾時，請稍後再試。')
}
export function transcriptText(m: Memo): string {
  return m.parts
    .map((p) => (p.start != null ? '[' + stamp(p.start) + '] ' : '') + p.words)
    .join('\n')
    .trim()
}
export async function maybeAutoSummarize(
  m: Memo,
  key: string,
  terms: string,
  onStatus?: (label: string) => void,
  customPrompt?: string,
): Promise<Memo> {
  if (
    m.demo ||
    m.phase !== 'ready' ||
    m.mode !== 'transcribe' ||
    m.slices?.length ||
    m.notes.trim() ||
    m.warning.includes('自動統整未完成')
  )
    return m
  const text = transcriptText(m)
  if (!text) return m
  onStatus?.('逐字稿完成 · 3.8-Flash 統整中…')
  try {
    const notes = await consolidate(text, key, terms, {
      kind: 'transcript',
      mode: 'flash',
      customPrompt,
    })
    return { ...m, notes, stale: false }
  } catch (e) {
    const reason = e instanceof Error ? e.message : '未取得統整結果。'
    const note =
      '逐字稿已完成，但自動統整未完成：' +
      reason +
      '（可於「會議統整」分頁按「產生全篇統整」重試）'
    return {
      ...m,
      warning: m.warning ? m.warning + '\n' + note : note,
    }
  }
}
export async function poll(j: Memo, key: string) {
  if (j.phase !== 'running') return j
  const slices = j.slices || [
    { start: 0, end: j.duration, offset: 0, task: j.task, taskMode: j.mode },
  ]
  let updated = false
  let issue: unknown
  const next = []
  for (const part of slices) {
    if (!part.task) {
      next.push(part)
      continue
    }
    try {
      const reply = await post<Reply>('poll', key, { id: part.task })
      next.push(received(part, reply, part.taskMode || j.mode))
      if (reply.state !== 'running') updated = true
    } catch (e) {
      issue = e
      next.push(part)
    }
  }
  if (issue && !updated) throw issue
  if (!updated && slices.some((s) => s.task)) return j
  return collect(j, next)
}
