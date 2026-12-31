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
      // Treat explicit truncation and an empty transcript as retryable. A
      // formatting warning alone (for example a long silence) is not a failure.
      const readable = result.parts.some((p) => p.words.trim())
      if (reply.incomplete || !readable || result.warning.includes('未確認轉寫完成')) {
        return {
          ...s,
          taskMode: activeMode,
          partial: readable ? result : s.partial,
          failure: readable ? '轉寫中斷，已保留收到的文字。' : '未收到可用的逐字稿。',
        }
      }
      return { ...s, taskMode: activeMode, result, partial: undefined }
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
  if (m.notes && m.slices && m.notes !== merge(m.slices).notes) {
    // Keep a hand-edited summary, but flag that the transcript has changed.
    merged.notes = m.notes
    base.stale = true
  }
  if (counts.ready > 0 || slices.some((s) => s.partial)) {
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
  onSlices?: (slices: Slice[], active: number) => void
}
async function waitCooldown(
  targetTime: number,
  labelPrefix: string,
  onStatus?: (label: string) => void,
) {
  while (Date.now() < targetTime) {
    const left = Math.ceil((targetTime - Date.now()) / 1000)
    onStatus?.(labelPrefix + ' · 再等 ' + left + ' 秒開始上傳')
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(1000, Math.max(50, targetTime - Date.now()))),
    )
  }
}
// Recheck on return to the page. A hidden tab is not a failed request.
function waitForPoll() {
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer)
      if (typeof document !== 'undefined')
        document.removeEventListener('visibilitychange', wake)
      resolve()
    }
    const wake = () => { if (!document.hidden) finish() }
    const timer = setTimeout(finish, 5000)
    if (typeof document !== 'undefined')
      document.addEventListener('visibilitychange', wake)
  })
}

export function nextUnfinished(slices: Slice[] = []) {
  return slices.findIndex((s) => !s.result && !s.task)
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
  // Bring corrections in the partial editor back to their source slices.
  // Work on a copy so a failed upload never mutates a saved record.
  const slices = structuredClone(initialSlices)
  if (m.slices && m.parts.length) {
    merge(slices, (index, source) => {
      const edited = m.parts[index]
      if (edited) source.words = edited.words
    })
  }
  const todo = slices
    .map((s, idx) => (!s.result && !s.task ? idx : -1))
    .filter((idx) => idx >= 0)
  // A restored record may already have a live job. Never upload it again.
  if (slices.some((s) => s.task) || !todo.length)
    return collect({ ...m, mode }, slices)
  const windows = slices.map(({ start, end }) => ({ start, end }))
  const sourceFile =
    f instanceof File
      ? f
      : new File([f], m.filename || 'audio.m4a', { type: m.mime })
  const todoWindows = todo.map((i) => windows[i])
  async function* pendingClips() {
    if (windows.length === 1) {
      yield { blob: sourceFile, offset: 0 }
      return
    }
    yield* (await import('./split')).split(sourceFile, todoWindows, m.duration)
  }
  const clips = pendingClips()
  let n = 0
  let lastStarted: number | undefined
  const snapshot = () => collect({ ...m, mode }, [...slices])
  const status = (i: number) => '第 ' + (i + 1) + ' / ' + windows.length + ' 段'
  options.onSlices?.([...slices], todo[0])
  try {
    for await (const clip of clips) {
      const i = todo[n]
      const label = status(i)
      const part: Slice = {
        ...slices[i], offset: clip.offset, failure: undefined, taskMode: mode,
      }
      slices[i] = part
      options.onSlices?.([...slices], i)
      if (lastStarted !== undefined && cooldownMs > 0)
        await waitCooldown(lastStarted + cooldownMs, label, onStatus)
      onStatus?.(label + ' · 上傳中')
      lastStarted = Date.now()
      const reply = await sendClip(
        m, clip.blob, part, key, terms,
        (p) => onStatus?.(label + (p < 1 ? ' · 上傳 ' + Math.floor(p * 100) + '%' : ' · 送出轉寫中')),
        mode, options.customPrompt,
      )
      slices[i] = received(part, reply, mode)
      if (slices[i].task) {
        // Save the ID before waiting, including the last or only segment.
        m = await checkpoint(snapshot())
        options.onSlices?.([...slices], i)
        onStatus?.(label + ' · 轉寫中')
        while (slices[i].task) {
          await waitForPoll()
          try {
            const next = await post<Reply>('poll', key, { id: slices[i].task })
            slices[i] = received(slices[i], next, mode)
          } catch {
            // Query failed, not necessarily the job. Hand the saved ID to
            // the normal reconnect UI. Never fall through to another upload.
            return snapshot()
          }
        }
      }
      if (!slices[i].result) break
      n++
      progress(sliceSummary(slices).ready / slices.length)
      if (n < todo.length) {
        options.onSlices?.([...slices], todo[n])
        onStatus?.(status(todo[n]) + ' · 準備音檔')
        m = await checkpoint(snapshot())
      }
    }
  } catch (e) {
    // Includes remux errors raised by the iterator before the next clip.
    const i = todo[n]
    if (i === undefined || slices[i].task) return snapshot()
    slices[i] = {
      ...slices[i],
      failure: e instanceof Error ? e.message : '無法確認送件，請檢查用量。',
    }
  }
  // Show a confirmed failure immediately, even if syncing the checkpoint takes time.
  if (n < todo.length && slices[todo[n]].failure) options.onSlices?.([...slices], -1)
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
