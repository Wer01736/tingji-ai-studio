export type Part = { start?: number; words: string }
export type Transcript = {
  notes: string
  parts: Part[]
  warning: string
  done: boolean
}
export type ModelMode = 'transcribe' | 'lite' | 'flash' | 'helium'
export const MODE_OPTIONS: {
  id: ModelMode
  label: string
  short: string
  detail: string
}[] = [
  {
    id: 'transcribe',
    label: '專寫＋統整（預設）',
    short: '專寫＋Flash',
    detail: 'gemini-3.5-transcribe 純逐字 → 3.8-Flash 統整',
  },
  {
    id: 'lite',
    label: '省額度直出（Lite）',
    short: 'Flash-Lite',
    detail: 'gemini-3.5-flash-lite 單段一次產出逐字與統整',
  },
  {
    id: 'flash',
    label: '標準直出（Flash）',
    short: '3.8-Flash',
    detail: 'gemini-3.8-flash 單段一次產出逐字與統整',
  },
  {
    id: 'helium',
    label: '進階直出（Helium）',
    short: 'Helium',
    detail: 'gemini-helium 單段一次產出逐字與統整',
  },
]
export type Memo = Transcript & {
  id: string
  name: string
  filename: string
  duration: number
  created: number
  updated: number
  mime: string
  task?: string
  slices?: Slice[]
  mode?: ModelMode
  driveAudioId?: string
  driveSyncId?: string
  // Local-only sync bookkeeping. Never serialize owner or base to Drive.
  syncOwner?: string
  syncBase?: string
  syncPending?: string
  // Content versions acknowledged by writers of the cloud record.
  syncHistory?: string[]
  phase: 'running' | 'ready' | 'failed'
  demo: boolean
  stale: boolean
  revision: number
  hasAudio: boolean
}
export const stamp = (t: number) => {
  const n = Math.max(0, Math.floor(t || 0))
  const digits = [Math.floor(n / 60) % 60, n % 60]
  if (n >= 3600) digits.unshift(Math.floor(n / 3600))
  return digits.map((x) => String(x).padStart(2, '0')).join(':')
}
export type WindowSpec = { start: number; end: number }
export type Slice = WindowSpec & {
  offset: number
  task?: string
  taskMode?: ModelMode
  result?: Transcript
  failure?: string
  partial?: Transcript
}
export const TOKENS_PER_SECOND = 32
export const SEGMENT_SECONDS = 900
export const EST_CHARS_PER_MINUTE = 240
export const INTERVALS = [0, 10, 15, 30, 50, 65] as const
export const COOLDOWN_SECONDS = 65
export function validInterval(value: number) {
  return INTERVALS.some((n) => n === value) ? value : COOLDOWN_SECONDS
}
export function plan(seconds: number, bytes = 0): WindowSpec[] {
  // Use 15-minute segments to keep verbatim output sharp and reduce truncation or drift.
  const n = Math.max(
    1,
    Math.ceil((seconds - 1) / SEGMENT_SECONDS),
    Math.ceil(bytes / (64 * 1024 ** 2)),
  )
  return Array.from({ length: n }, (_, i) => ({
    start: Math.floor((i * seconds) / n),
    end: i + 1 === n ? seconds : Math.floor(((i + 1) * seconds) / n),
  }))
}
export function estimateQuota(
  seconds: number,
  bytes = 0,
  intervalSeconds = COOLDOWN_SECONDS,
  mode: ModelMode = 'transcribe',
) {
  const windows = plan(seconds, bytes)
  const segments = windows.length
  // Model-specific audio estimate only. Prompts and overlap are additional.
  const rate = mode === 'transcribe' ? 25 : TOKENS_PER_SECOND
  const audioTokens = Math.max(0, Math.round(seconds * rate))
  const tokensPerSegment = Math.round(audioTokens / segments)
  const minutesPerSegment = Math.round((seconds / segments / 60) * 10) / 10
  const estChars = Math.max(0, Math.round((seconds / 60) * EST_CHARS_PER_MINUTE))
  // Waiting overlaps processing. The last segment has no following gap.
  const intervalMinutes = validInterval(intervalSeconds) / 60
  const estimate = (perSegment: number) =>
    Math.ceil(perSegment + (segments - 1) * Math.max(perSegment, intervalMinutes))
  const estMinutesLow = estimate(.8)
  const estMinutesHigh = Math.max(estMinutesLow + 1, estimate(2.2))
  const estMinutes = estMinutesHigh
  return {
    segments,
    rate,
    audioTokens,
    tokensPerSegment,
    minutesPerSegment,
    estChars,
    estMinutesLow,
    estMinutesHigh,
    estMinutes,
  }
}
export function parseOutput(
  input: string,
  duration: number,
  incomplete = false,
  offset = 0,
): Transcript {
  const raw = input
    .replace(/\r\n?/g, '\n')
    .trim()
    .replace(/^\x60{3}[^\n]*\n?|\n?\x60{3}$/g, '')
    .trim()
  if (!raw) throw Error('未收到可用的文字，請確認錄音有可辨識的語音。')
  const lines: string[] = [],
    summary: string[] = []
  let mode = 'unknown',
    words = false,
    closed = false,
    ended = false,
    legacy = false,
    odd = false
  for (const line of raw.split('\n')) {
    switch (line.trim()) {
      case '<<<WORDS>>>':
        legacy = mode === 'notes'
        words = true
        mode = 'words'
        break
      case '<<<END_WORDS>>>':
        closed = true
        mode = 'after'
        break
      case '<<<NOTES>>>':
        mode = 'notes'
        break
      case '<<<END>>>':
        ended = true
        if (mode === 'words' && legacy) closed = true
        mode = 'end'
        break
      default:
        if (mode === 'notes') summary.push(line)
        else if (line.trim()) {
          if (mode !== 'words') odd = true
          lines.push(line)
        }
    }
  }
  const notes = summary.join('\n').trim(),
    parts: Part[] = [],
    issues: string[] = []
  let last = 0,
    stamped = false
  for (const line of lines) {
    const m = line.trim().match(/^\[(?:(\d+):)?(\d{1,3}):(\d{2})\]\s*(.*)/)
    if (m) {
      const t = Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3])
      if (
        +m[3] < 60 &&
        (!m[1] || +m[2] < 60) &&
        t <= duration + 1 &&
        t >= last
      ) {
        if (t - last > 100)
          issues.push(
            stamp(Math.round(last + offset)) +
              ' 至 ' +
              stamp(Math.round(t + offset)) +
              ' 間隔較長',
          )
        last = t
        stamped = true
        parts.push({ start: t, words: m[4] })
        continue
      }
      odd = true
    }
    if (parts.length && !line.trim().startsWith('[') && stamped)
      parts[parts.length - 1].words += '\n' + line
    else parts.push({ words: line })
  }
  if (!parts.some((p) => p.words.trim())) issues.push('未收到逐字稿')
  else {
    if (!words || odd || !stamped) issues.push('時間或段落格式異常')
    if (parts.some((p) => !p.words.trim())) issues.push('有時間標記未附文字')
    if (!closed || incomplete) issues.push('未確認轉寫完成')
    if (stamped && duration - last > 100)
      issues.push(stamp(Math.round(last + offset)) + ' 後請核對原音')
  }
  const done = issues.length === 0
  if (!notes || !ended) issues.push(notes ? '統整可能不完整' : '尚無統整')
  return {
    parts,
    notes,
    done,
    warning: issues.length
      ? issues.slice(0, 4).join('。') + '。已保留收到的文字。'
      : '',
  }
}
export function parseTranscriptOnly(
  input: string,
  duration: number,
  incomplete = false,
): Transcript {
  const raw = input
    .replace(/\r\n?/g, '\n')
    .trim()
    .replace(/^\x60{3}[^\n]*\n?|\n?\x60{3}$/g, '')
    .trim()
  if (!raw) throw Error('未收到可用的文字，請確認錄音有可辨識的語音。')
  if (raw.includes('<<<WORDS>>>')) return parseOutput(raw, duration, incomplete)
  const parts: Part[] = []
  let last = 0
  for (const line of raw.split('\n')) {
    const t = line.trim()
    if (!t) continue
    const m = t.match(/^\[(?:(\d+):)?(\d{1,3}):(\d{2})\]\s*(.*)/)
    if (m) {
      const sec = Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3])
      if (
        +m[3] < 60 &&
        (!m[1] || +m[2] < 60) &&
        sec <= duration + 2 &&
        sec >= last
      ) {
        last = sec
        parts.push({ start: sec, words: m[4] })
        continue
      }
    }
    if (parts.length && parts[parts.length - 1].start != null && !parts[parts.length - 1].words)
      parts[parts.length - 1].words = t
    else parts.push({ words: t })
  }
  const clean = parts.filter((p) => p.words.trim())
  if (!clean.length) throw Error('未收到可用的文字，請確認錄音有可辨識的語音。')
  return {
    parts: clean,
    notes: '',
    done: !incomplete,
    warning: incomplete ? '未確認轉寫完成，已保留收到的文字。' : '',
  }
}
export function merge(
  slices: Slice[],
  onPart?: (outputIndex: number, source: Part) => void,
): Transcript {
  const parts: Part[] = [],
    summaries: string[] = [],
    alerts: string[] = []
  let done = true
  for (const s of slices) {
    const label = stamp(s.start) + '–' + stamp(s.end)
    if (!s.result && !s.partial) {
      done = false
      alerts.push(label + ' ' + (s.failure || '尚未收到結果'))
      parts.push({ start: s.start, words: '〔此段缺少逐字稿，請核對原音〕' })
      continue
    }
    const r = s.result ?? s.partial!
    if (!s.result && s.failure) alerts.push(label + ' ' + s.failure)
    if (!s.result || !r.done) done = false
    if (r.warning) alerts.push(label + ' ' + r.warning)
    if (r.notes)
      summaries.push((slices.length > 1 ? '【' + label + '】\n' : '') + r.notes)
    if (!r.parts.some((p) => p.words.trim()))
      parts.push({ start: s.start, words: '〔未收到此段文字〕' })
    const prev = parts.at(-1)
    for (const [i, p] of r.parts.entries()) {
      if (p.start == null) {
        onPart?.(parts.length, p)
        parts.push({ ...p })
        continue
      }
      const t = Math.round(s.offset + p.start)
      // Never fuzzy-delete words. Only collapse an exact, substantial duplicate in actual shared time.
      if (
        !i &&
        prev?.start != null &&
        t < s.start &&
        prev.start >= Math.floor(s.offset) &&
        Math.abs(t - prev.start) <= 1 &&
        p.words.trim().length >= 8 &&
        prev.words.trim() === p.words.trim()
      )
        continue
      onPart?.(parts.length, p)
      parts.push({
        ...p,
        start: Math.max(s.start, Math.min(t, Math.floor(s.end))),
      })
    }
  }
  return {
    parts,
    notes: summaries.join('\n\n'),
    done,
    warning: alerts.join('\n'),
  }
}
export const sampleText = `<<<NOTES>>>
會議重點

會議於 10 點開始，總數為 25。

待辦事項

請於週五交付報告。負責人未提及。
<<<WORDS>>>
[00:00:00] The meeting starts at ten.
[00:00:02] Please send the report on Friday.
[00:00:04] The total is twenty-five.
<<<END>>>`
export function newMemo(file: File, duration: number, demo = false): Memo {
  const ext = file.name.split('.').pop()?.toLowerCase()
  const mime =
    ext === 'm4a'
      ? 'audio/m4a'
      : ext === 'mp3'
        ? 'audio/mp3'
        : ext === 'wav'
          ? 'audio/wav'
          : ''
  if (
    !mime ||
    file.size === 0 ||
    file.size > 1024 ** 3 ||
    !Number.isFinite(duration) ||
    duration <= 0
  )
    throw Error('請選擇 1 GB 內，且可播放的 M4A、MP3 或 WAV。')
  const now = new Date()
  const stem = file.name.replace(/\.[^.]+$/, '').trim()
  return {
    id: crypto.randomUUID(),
    name: demo ? '範例・週五報告' : (stem || '未命名錄音').slice(0, 100),
    filename: file.name,
    duration,
    created: +now,
    updated: +now,
    mime,
    phase: 'running',
    hasAudio: true,
    stale: false,
    notes: '',
    warning: '',
    parts: [],
    done: false,
    demo,
    revision: 0,
  }
}
