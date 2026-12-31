import {
  useState,
  useEffect,
  useRef,
  useMemo,
  memo,
  type ReactNode,
} from 'react'
import {
  ChevronLeft,
  Play,
  Pause,
  RotateCcw,
  RotateCw,
  Share2,
  Download,
  Trash2,
  FileText,
  AudioLines,
  X,
  Copy,
  MoreHorizontal,
  CloudUpload,
  ExternalLink,
} from 'lucide-react'
import { MODE_OPTIONS, type Memo, type ModelMode, stamp } from './model'
import { save } from './db'
import {
  archive,
  baseName,
  build,
  hasText,
  hasWords,
} from './exports'
import { sliceSummary } from './gemini'
import { formatResetTime, isQuotaMessage } from './quota'

export function Modal({
  title,
  children,
  close,
}: {
  title: string
  children: ReactNode
  close: () => void
}) {
  const el = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = el.current!
    d.showModal()
    return () => d.close()
  }, [])
  return (
    <dialog
      ref={el}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <div className="row spread">
        <h2>{title}</h2>
        <button className="icon" aria-label="關閉" onClick={close}>
          <X />
        </button>
      </div>
      <div id="modalBody">{children}</div>
    </dialog>
  )
}
export function useURL(blob?: Blob) {
  const [url, set] = useState('')
  useEffect(() => {
    if (!blob) {
      set('')
      return
    }
    const s = URL.createObjectURL(blob)
    set(s)
    return () => URL.revokeObjectURL(s)
  }, [blob])
  return url
}
function download(f: File) {
  const url = URL.createObjectURL(f),
    a = document.createElement('a')
  a.download = f.name
  a.href = url
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}
function Export({
  m,
  source,
  notes,
  driveConnected,
  onSaveToDrive,
  close,
}: {
  m: Memo
  source?: Blob
  notes: boolean
  driveConnected?: boolean
  onSaveToDrive?: (
    files: File[],
  ) => Promise<{ name: string; webViewLink?: string }[]>
  close: () => void
}) {
  const [sel, set] = useState({
    notes: !!m.notes.trim() && (notes || !hasWords(m)),
    words: hasWords(m) && (!notes || !m.notes.trim()),
    audio: false,
  })
  const [msg, say] = useState(''),
    [driveLink, setDriveLink] = useState(''),
    [busy, wait] = useState(false),
    [zip, setZip] = useState<File>()
  const { files, text } = useMemo(
    () => build(m, source, { ...sel, format: 'txt' }),
    [m, source, sel],
  )
  const dual = files.length > 1
  const textSelected = sel.notes || sel.words
  const canShareFiles = !!files.length && !!navigator.canShare?.({ files })
  const canShareText =
    !canShareFiles && !sel.audio && !!text && typeof navigator.share === 'function'
  const share = canShareFiles || canShareText
  const extLabel = '.txt'
  async function dl() {
    if (!dual) {
      download(files[0])
      say('已下載 ' + files[0].name)
      return
    }
    if (zip) {
      download(zip)
      say('已下載 ' + zip.name)
      return
    }
    wait(true)
    try {
      const z = await archive(files, baseName(m), (v) =>
        say('正在打包 ' + v + '%'),
      )
      setZip(z)
      say('已備妥，若未下載可再按一次。')
      download(z)
    } catch {
      say('打包失敗，請分開下載。')
    } finally {
      wait(false)
    }
  }
  async function saveDrive() {
    if (!onSaveToDrive || !files.length) return
    wait(true)
    setDriveLink('')
    try {
      let target: File[] = files
      if (dual) {
        const z =
          zip ||
          (await archive(files, baseName(m), (v) =>
            say('正在打包 ' + v + '%'),
          ))
        setZip(z)
        target = [z]
      }
      say('正在存到 Google 雲端硬碟「聽記」資料夾…')
      const uploaded = await onSaveToDrive(target)
      const first = uploaded[0]
      if (first?.webViewLink) setDriveLink(first.webViewLink)
      say(`已存至 Google 雲端硬碟「聽記」：${first?.name || target[0].name}`)
    } catch (e) {
      say((e as Error).message || '存到 Google 雲端硬碟失敗，請重試。')
    } finally {
      wait(false)
    }
  }
  async function shareNow() {
    if (!files.length) return
    try {
      if (canShareFiles) {
        await navigator.share({ files, title: baseName(m) })
        say('已保留選項，可以再次分享。')
        return
      }
      if (typeof navigator.share === 'function' && text && !sel.audio) {
        await navigator.share({ title: baseName(m), text })
        say('已以文字方式開啟分享。')
        return
      }
    } catch (e) {
      if ((e as Error).name === 'AbortError') return
      if (canShareFiles && typeof navigator.share === 'function' && text && !sel.audio) {
        try {
          await navigator.share({ title: baseName(m), text })
          say('已改用文字方式開啟分享。')
          return
        } catch (err) {
          if ((err as Error).name === 'AbortError') return
        }
      }
      say('此環境無法直接分享，請改用下載或複製文字。')
      return
    }
    if (text && !sel.audio) {
      try {
        await navigator.clipboard.writeText(text)
        say('此瀏覽器不支援直接分享，已複製文字。')
        return
      } catch {
        /* fall through */
      }
    }
    say('此瀏覽器不支援直接分享，請先下載後再傳送。')
  }
  function pick(
    k: keyof typeof sel,
    label: string,
    description: string,
    ok: boolean,
  ) {
    return (
      <label className="choice">
        <span className="tile">
          {k === 'audio' ? <AudioLines /> : <FileText />}
        </span>
        <span className="optionLabel">
          <b>{label}</b>
          <small>{description}</small>
        </span>
        <input
          type="checkbox"
          checked={sel[k]}
          disabled={!ok || busy}
          onChange={() => {
            set({ ...sel, [k]: !sel[k] })
            setZip(undefined)
            say('')
          }}
        />
      </label>
    )
  }
  return (
    <Modal title="匯出與分享" close={close}>
      <p className="muted">選擇要匯出的內容（純文字 .txt）</p>
      <div className="choices">
        {pick(
          'notes',
          '會議統整',
          m.stale ? '逐字稿已變更，請核對' : '重點、決議與待辦',
          !!m.notes.trim(),
        )}
        {pick(
          'words',
          '逐字稿',
          m.warning ? '部分內容待核對' : '含時間標記',
          hasWords(m),
        )}
        {pick(
          'audio',
          '原始錄音',
          source ? (source.size / 1e6).toFixed(2) + ' MB' : '無錄音檔',
          !!source,
        )}
      </div>
      <p className="muted" role="status">
        {msg ||
          (!files.length
            ? '請選擇內容'
            : dual
              ? textSelected
                ? extLabel + ' 和原始錄音'
                : '原始錄音'
              : files[0].name)}
      </p>
      <div className="row exportButtons">
        <button
          className="primary"
          disabled={!files.length || busy}
          onClick={dl}
        >
          <Download />
          {dual ? '下載 ZIP' : sel.audio ? '下載錄音' : '下載 ' + extLabel}
        </button>
        <button
          className="alt"
          disabled={!files.length || busy}
          onClick={shareNow}
        >
          <Share2 />
          分享
        </button>
      </div>
      {driveConnected && onSaveToDrive && (
        <button
          type="button"
          className="alt full driveSaveBtn"
          disabled={!files.length || busy}
          onClick={() => void saveDrive()}
        >
          <CloudUpload />
          存到 Google 雲端硬碟「聽記」
        </button>
      )}
      {driveLink && (
        <a
          className="driveFolderLink"
          href={driveLink}
          target="_blank"
          rel="noopener noreferrer"
        >
          <ExternalLink />
          開啟剛儲存的檔案
        </a>
      )}
      {text && !sel.audio && (
        <button
          className="link"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text)
              say('已複製文字')
            } catch {
              say('無法複製，請下載 .txt。')
            }
          }}
        >
          <Copy />
          複製文字
        </button>
      )}
      <p className="muted">
        {share
          ? '手機／平板可點「分享 → 儲存到檔案」自選資料夾。'
          : '若無法直接分享，請先下載 .txt 或複製文字後再傳送。'}
      </p>
    </Modal>
  )
}

function useWave(audio: Blob | undefined, seconds: number) {
  const [peaks, set] = useState<number[]>([])
  useEffect(() => {
    let disposed = false
    if (!audio) return
    if (audio.size > 36e6 || seconds > 1200 || !window.AudioContext) {
      import('./scan')
        .then((mod) => mod.scan(audio, seconds, () => disposed))
        .then((out) => {
          if (!disposed) set(out)
        })
        .catch(() => {})
      return () => {
        disposed = true
      }
    }
    async function decode(blob: Blob) {
      const ctx = new AudioContext({ sampleRate: 12000 })
      try {
        const buf = await ctx.decodeAudioData(await blob.arrayBuffer())
        const data = buf.getChannelData(0),
          n = Math.max(1, Math.floor(data.length / 144)),
          out = []
        for (let i = 0; i < 144; i++) {
          let v = 0
          for (let j = i * n; j < Math.min((i + 1) * n, data.length); j += 3)
            v = Math.max(v, Math.abs(data[j]))
          out.push(v)
        }
        const max = Math.max(0.0001, ...out)
        if (!disposed) set(out.map((x) => Math.sqrt(x / max)))
      } finally {
        await ctx.close()
      }
    }
    decode(audio).catch(() => {})
    return () => {
      disposed = true
    }
  }, [audio, seconds])
  return peaks
}
const Segment = memo(function Segment({
  text,
  t,
  hasAudio,
  active,
  edit,
  jump,
  i,
}: {
  text: string
  t?: number
  hasAudio: boolean
  active: boolean
  edit: (i: number, s: string) => void
  jump: (v: number) => void
  i: number
}) {
  return (
    <div className={'segment' + (active ? ' current' : '')}>
      {t != null && (
        <button disabled={!hasAudio} className="jump" onClick={() => jump(t)}>
          <Play />
          {stamp(t)}
        </button>
      )}
      <div className="expand">
        <span aria-hidden="true">{text + '\u200b'}</span>
        <textarea
          value={text}
          rows={1}
          aria-label={'逐字稿第 ' + (i + 1) + ' 段'}
          onChange={(e) => edit(i, e.target.value)}
        />
      </div>
    </div>
  )
})
type Props = {
  initial: Memo
  source?: Blob
  back: () => void
  erase: () => Promise<void>
  initialError: string
  syncStatus?: string
  consolidate?: (m: Memo) => Promise<string>
  hasKey?: boolean
  mode?: ModelMode
  setMode?: (m: ModelMode) => void
  openSettings?: () => void
  openPromptSettings?: () => void
  onRetryRemaining?: (m: Memo, selectedMode: ModelMode) => void
  driveConnected?: boolean
  onSaveToDrive?: (
    files: File[],
  ) => Promise<{ name: string; webViewLink?: string }[]>
  onSyncMemo?: (memo: Memo) => Promise<string | undefined>
  onLoadDriveAudio?: (driveAudioId: string) => Promise<Blob | undefined>
}
export default function Editor({
  initial,
  source,
  back,
  erase,
  initialError,
  syncStatus,
  consolidate,
  hasKey,
  mode = 'transcribe',
  setMode,
  openSettings,
  openPromptSettings,
  onRetryRemaining,
  driveConnected,
  onSaveToDrive,
  onSyncMemo,
  onLoadDriveAudio,
}: Props) {
  const [m, set] = useState(initial),
    [notes, tab] = useState(false),
    [modal, show] = useState(''),
    [confirmAction, setConfirmAction] = useState<'' | 'audio' | 'record'>(''),
    [leavePrompt, setLeavePrompt] = useState(false),
    [error, err] = useState(initialError),
    [toast, setToast] = useState(''),
    [merging, setMerging] = useState(false),
    [loadingDriveAudio, setLoadingDriveAudio] = useState(false)
  const toastTimer = useRef<number>(0)
  const [status, info] = useState(initialError ? '尚未儲存' : '已存於此瀏覽器')
  const hasContent = hasText(m)
  function flash(message: string) {
    setToast(message)
    clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(''), 2600)
  }
  useEffect(() => () => clearTimeout(toastTimer.current), [])
  function quickExport() {
    const current = latest.current
    if (!hasText(current)) return
    void flush()
    try {
      const { files } = build(current, audio, {
        notes: !!current.notes.trim(),
        words: hasWords(current),
        audio: false,
        format: 'txt',
      })
      if (!files.length) return
      download(files[0])
      flash('已匯出 ' + files[0].name)
    } catch (e) {
      flash((e as Error).message || '匯出失敗，請重試。')
    }
  }
  async function quickShare() {
    const current = latest.current
    if (!hasText(current)) return
    void flush()
    try {
      const { files, text } = build(current, audio, {
        notes: !!current.notes.trim(),
        words: hasWords(current),
        audio: false,
        format: 'txt',
      })
      if (files.length && navigator.canShare?.({ files })) {
        await navigator.share({ files, title: baseName(current) })
        return
      }
      if (text && typeof navigator.share === 'function') {
        await navigator.share({ title: baseName(current), text })
        return
      }
      show('export')
      flash('請在這裡下載或複製文字後分享。')
    } catch (e) {
      if ((e as Error).name !== 'AbortError') {
        show('export')
        flash('此環境無法直接分享，請改用下載或複製文字。')
      }
    }
  }
  const count = useMemo(
    () =>
      m.parts.reduce(
        (n, p) => n + Array.from(p.words.replace(/\s/g, '')).length,
        0,
      ),
    [m.parts],
  )
  const end = useRef<HTMLDivElement>(null)
  function switchTab(value: boolean) {
    tab(value)
    const content = document.getElementById('content')
    if (content && content.getBoundingClientRect().top < 0)
      content.scrollIntoView()
  }
  const [time, seek] = useState(0),
    [playing, play] = useState(false),
    [rate, speed] = useState(1)
  const [audio, setAudio] = useState(source),
    ref = useRef<HTMLAudioElement>(null)
  const url = useURL(audio),
    peaks = useWave(audio, m.duration)
  const rev = useRef(m.revision),
    queue = useRef(Promise.resolve(true)),
    latest = useRef(initial),
    saved = useRef<Memo | undefined>(initialError ? undefined : initial)
  const [busy, wait] = useState(false)
  const syncRef = useRef(onSyncMemo)
  syncRef.current = onSyncMemo
  function update(next: Memo) {
    latest.current = next
    set(next)
    info('儲存中…')
  }
  function flush(clear = false) {
    return (queue.current = queue.current.then(async () => {
      const target = latest.current
      // An earlier queued save may already have saved the same snapshot.
      if (target === saved.current && !clear) return true
      try {
        const row = await save({ ...target, revision: rev.current }, clear ? null : undefined)
        rev.current = row.revision
        if (target === latest.current) {
          latest.current = row
          saved.current = row
          info('已存於此瀏覽器')
          err('')
        } else {
          saved.current = target
        }
        if (syncRef.current && !target.demo) void syncRef.current(row).catch(() => {})
        return true
      } catch (e) {
        err((e as Error).message)
        info('儲存失敗，請先匯出')
        return false
      }
    }))
  }
  useEffect(() => {
    if (m === saved.current) return
    const id = setTimeout(() => flush(), 500)
    return () => clearTimeout(id)
  }, [m])
  useEffect(() => {
    const hide = () => {
      if (document.hidden && latest.current !== saved.current) void flush()
    }
    const leave = (e: BeforeUnloadEvent) => {
      if (latest.current !== saved.current) {
        e.preventDefault()
        e.returnValue = true
      }
    }
    document.addEventListener('visibilitychange', hide)
    window.addEventListener('beforeunload', leave)
    return () => {
      document.removeEventListener('visibilitychange', hide)
      window.removeEventListener('beforeunload', leave)
    }
  }, [])
  const edit = useMemo(
    () => (i: number, words: string) => {
      const r = latest.current,
        parts = r.parts.slice()
      parts[i] = { ...parts[i], words }
      update({ ...r, parts, stale: !!r.notes.trim() })
    },
    [],
  )
  const jump = useMemo(
    () =>
      (t: number, run = true) => {
        const player = ref.current
        if (!player) return
        player.currentTime = Math.max(0, Math.min(t, initial.duration))
        seek(player.currentTime)
        if (run)
          void player
            .play()
            .catch(() => err('無法播放，請確認瀏覽器支援此錄音格式。'))
      },
    [initial.duration],
  )
  return (
    <main id="editor" className="page">
      <div className="editorHead">
        <button
          className="icon"
          aria-label="回首頁"
          disabled={busy}
          onClick={async () => {
            wait(true)
            if (await flush()) back()
            else {
              wait(false)
              setLeavePrompt(true)
            }
          }}
        >
          <ChevronLeft />
        </button>
        <input
          id="title"
          aria-label="標題"
          value={m.name}
          onChange={(e) => update({ ...latest.current, name: e.target.value })}
          maxLength={100}
        />
        <button
          className="icon"
          aria-label="管理紀錄"
          onClick={() => {
            setConfirmAction('')
            show('manage')
          }}
        >
          <MoreHorizontal />
        </button>
      </div>
      <div className="meta" role="status">
        {m.demo ? '範例 · ' : ''}
        {status}
        {syncStatus && !m.demo && ' · ' + syncStatus}
      </div>
      {error && <div className="warn">{error}</div>}
      <div className={'workspace' + (!audio ? ' textOnly' : '')}>
        {audio && (
          <aside>
            <section id="player">
              <audio
                ref={ref}
                src={url || undefined}
                preload="metadata"
                playsInline
                onPlay={() => play(true)}
                onPause={() => play(false)}
                onTimeUpdate={(e) => seek(e.currentTarget.currentTime)}
                onError={() => err('此瀏覽器無法解碼音檔，可匯出原音。')}
              />
              <div className="row spread">
                <span className="tag">
                  {m.filename.split('.').pop()?.toUpperCase()} ·{' '}
                  {peaks.length
                    ? m.duration > 1200 || audio.size > 36e6
                      ? '取樣波形'
                      : '原音波形'
                    : '播放時間軸'}
                </span>
                <button
                  className="sm"
                  aria-label="播放速度"
                  onClick={() => {
                    const a = [1, 1.25, 1.5, 2, 0.75],
                      v = a[(a.indexOf(rate) + 1) % a.length]
                    ref.current!.playbackRate = v
                    speed(v)
                  }}
                >
                  {rate}×
                </button>
              </div>
              <div className="seek">
                <svg
                  viewBox="0 0 432 64"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  {Array.from({ length: 144 }, (_, i) => {
                    const h = peaks.length
                      ? Math.max(1, 29 * peaks[i])
                      : i % 12 === 0
                        ? 12
                        : 4
                    return (
                      <path
                        key={i}
                        d={'M' + (1.5 + 3 * i) + ' ' + (32 - h) + 'v' + h * 2}
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        stroke={
                          i / 144 <= time / m.duration ? '#ceb4ff' : '#796d98'
                        }
                      />
                    )
                  })}
                  <path
                    stroke="white"
                    strokeWidth="2"
                    d={'M' + (432 * time) / m.duration + ' 0v64'}
                  />
                </svg>
                <input
                  id="seek"
                  aria-label="播放位置"
                  type="range"
                  value={time}
                  min="0"
                  max={m.duration}
                  step="0.01"
                  onChange={(e) => jump(+e.target.value, false)}
                />
              </div>
              <div className="row spread time">
                <span>{stamp(time)}</span>
                <span>{stamp(m.duration)}</span>
              </div>
              <div className="transport">
                <button
                  className="icon"
                  aria-label="倒退 10 秒"
                  onClick={() => jump(time - 10, false)}
                >
                  <RotateCcw />
                  <small>10</small>
                </button>
                <button
                  className="round"
                  aria-label={playing ? '暫停' : '播放'}
                  onClick={() =>
                    playing
                      ? ref.current?.pause()
                      : jump(time >= m.duration - 0.01 ? 0 : time)
                  }
                >
                  {playing ? <Pause /> : <Play />}
                </button>
                <button
                  className="icon"
                  aria-label="前進 10 秒"
                  onClick={() => jump(time + 10, false)}
                >
                  <RotateCw />
                  <small>10</small>
                </button>
              </div>
            </section>
          </aside>
        )}
        <section id="content">
          {m.warning && <div className="warn">{m.warning}</div>}
          {!audio && m.driveAudioId && driveConnected && onLoadDriveAudio && (
            <div className="resumeBar">
              <div className="resumeText">
                <b>尚未在此裝置載入原音</b>
                <span className="muted">
                  此紀錄來自 Google 雲端硬碟「聽記」資料夾，可重新載入原音播放或續傳。
                </span>
              </div>
              <button
                type="button"
                className="alt"
                disabled={loadingDriveAudio}
                onClick={async () => {
                  setLoadingDriveAudio(true)
                  err('')
                  try {
                    const loaded = await onLoadDriveAudio(m.driveAudioId!)
                    if (loaded) {
                      setAudio(loaded)
                      flash('已從「聽記」載入原音')
                    }
                  } catch (e) {
                    err((e as Error).message || '無法從雲端硬碟載入原音。')
                  } finally {
                    setLoadingDriveAudio(false)
                  }
                }}
              >
                {loadingDriveAudio ? '載入中…' : '從「聽記」載入原音'}
              </button>
            </div>
          )}
          {(() => {
            const counts = m.slices?.length ? sliceSummary(m.slices) : null
            const remaining = counts ? counts.failed + counts.pending : 0
            if (remaining <= 0) return null
            const quotaHit = isQuotaMessage(m.warning)
            return (
              <div className="resumeBar">
                <div className="resumeText">
                  <b>
                    已完成 {counts!.ready} / {counts!.total} 段，尚餘 {remaining} 段未完成
                  </b>
                  <span className="muted">
                    {quotaHit
                      ? `若為每日額度上限，預計於 ${formatResetTime()}（太平洋 00:00）重置；屆時可回來續傳。`
                      : '已完成的段落已保存，可隨時續傳剩餘段落。'}
                  </span>
                </div>
                {!hasKey && openSettings ? (
                  <button
                    type="button"
                    className="alt"
                    onClick={async () => {
                      await flush()
                      openSettings()
                    }}
                  >
                    輸入金鑰續傳
                  </button>
                ) : audio && onRetryRemaining ? (
                  <div className="resumeActions">
                    {setMode && (
                      <select
                        className="modeSelect"
                        aria-label="續傳使用模型"
                        value={mode}
                        onChange={(e) => setMode(e.target.value as ModelMode)}
                      >
                        {MODE_OPTIONS.map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.short}
                          </option>
                        ))}
                      </select>
                    )}
                    <button
                      type="button"
                      className="alt"
                      disabled={busy}
                      onClick={async () => {
                        if (await flush()) onRetryRemaining({ ...latest.current, revision: rev.current }, mode)
                      }}
                    >
                      續傳剩餘 {remaining} 段
                    </button>
                  </div>
                ) : (
                  <span className="muted">找不到原始錄音，無法續傳</span>
                )}
              </div>
            )
          })()}
          <div className="tabs">
            <button
              aria-pressed={!notes}
              className={notes ? '' : 'sel'}
              onClick={() => switchTab(false)}
            >
              逐字稿
            </button>
            <button
              aria-pressed={notes}
              className={notes ? 'sel' : ''}
              onClick={() => switchTab(true)}
            >
              會議統整
            </button>
          </div>
          {notes ? (
            <>
              <div className="row spread">
                <p className="hint">
                  {!m.notes
                    ? '尚未有統整內容，可自行填寫'
                    : m.stale
                      ? '逐字稿已修改，請核對統整'
                      : '點文字即可編輯'}
                </p>
                {!m.demo && (
                  <div className="summaryActions">
                    {(openPromptSettings || openSettings) && (
                      <button
                        type="button"
                        className="link"
                        disabled={merging}
                        onClick={() => (openPromptSettings || openSettings)?.()}
                      >
                        修改 Prompt
                      </button>
                    )}
                    {consolidate &&
                      (m.notes.includes('【') || hasWords(m)) && (
                        <button
                          type="button"
                          className="link"
                          disabled={merging}
                          onClick={async () => {
                            setMerging(true)
                            err('')
                            try {
                              const hadSegmentedNotes = m.notes.includes('【')
                              const hadNotes = !!m.notes.trim()
                              const unified = await consolidate(latest.current)
                              update({
                                ...latest.current,
                                notes: unified,
                                stale: false,
                              })
                              flash(
                                hadSegmentedNotes
                                  ? '已整合全篇統整'
                                  : hadNotes
                                    ? '已依最新設定重新統整'
                                    : '已產生全篇統整',
                              )
                            } catch (e) {
                              err(
                                (e as Error).message || '整合失敗，請稍後再試。',
                              )
                            } finally {
                              setMerging(false)
                            }
                          }}
                        >
                          {merging
                            ? '統整中…'
                            : m.notes.includes('【')
                              ? '整合全篇統整'
                              : !m.notes.trim()
                                ? '產生全篇統整'
                                : '重新統整全篇'}
                        </button>
                      )}
                  </div>
                )}
              </div>
              <textarea
                id="minutes"
                aria-label="會議統整內容"
                value={m.notes}
                onChange={(e) =>
                  update({ ...latest.current, notes: e.target.value, stale: false })
                }
              />
            </>
          ) : (
            <>
              <div className="row spread transcriptInfo">
                <span>
                  {m.parts.length} 段　·　{count.toLocaleString('zh-TW')} 字
                </span>
                {m.parts.length > 5 && (
                  <button
                    className="link"
                    onClick={() =>
                      end.current?.scrollIntoView({ block: 'end' })
                    }
                  >
                    跳到最後一段 ↓
                  </button>
                )}
              </div>
              <p className="hint">
                {audio ? '點時間回聽，' : ''}點文字即可編輯
                {!m.parts.length ? '（目前無內容）' : ''}
              </p>
              {m.parts.map((p, i) => (
                <Segment
                  key={i}
                  i={i}
                  text={p.words}
                  t={p.start}
                  active={
                    !!audio &&
                    p.start != null &&
                    time >= p.start &&
                    time < (m.parts[i + 1]?.start ?? Infinity)
                  }
                  hasAudio={!!audio}
                  edit={edit}
                  jump={jump}
                />
              ))}
              <div ref={end} className="endMark">
                {m.done ? '共 ' + m.parts.length + ' 段' : '部分內容待核對'}
                {m.parts.length > 5 && (
                  <button
                    className="link"
                    onClick={() => window.scrollTo(0, 0)}
                  >
                    回開頭 ↑
                  </button>
                )}
              </div>
            </>
          )}
          <div className="actions">
            <button
              type="button"
              className="alt quickBtn"
              disabled={!hasContent}
              onClick={quickExport}
            >
              <Download />
              下載
            </button>
            <button
              type="button"
              className="alt quickBtn"
              disabled={!hasContent}
              onClick={quickShare}
            >
              <Share2 />
              分享
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => {
                void flush()
                show('export')
              }}
            >
              <FileText />
              匯出
            </button>
          </div>
        </section>
      </div>
      {toast && (
        <div id="toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
      {modal === 'export' && (
        <Export
          m={m}
          source={audio}
          notes={notes}
          driveConnected={driveConnected}
          onSaveToDrive={onSaveToDrive}
          close={() => show('')}
        />
      )}
      {leavePrompt && (
        <Modal title="尚未儲存" close={() => setLeavePrompt(false)}>
          <p>修改尚未儲存，確定要離開？</p>
          <div className="row exportButtons">
            <button className="alt" onClick={() => setLeavePrompt(false)}>
              留在此頁
            </button>
            <button className="alt danger" onClick={back}>
              仍要離開
            </button>
          </div>
        </Modal>
      )}
      {modal === 'manage' && (
        <Modal
          title="管理紀錄"
          close={() => {
            setConfirmAction('')
            show('')
          }}
        >
          <p>僅影響此瀏覽器內的副本</p>
          {confirmAction === 'audio' ? (
            <div className="stack">
              <p className="warn">確定刪除錄音副本？文字紀錄會保留。</p>
              <div className="row exportButtons">
                <button
                  className="alt"
                  disabled={busy}
                  onClick={() => setConfirmAction('')}
                >
                  取消
                </button>
                <button
                  className="primary"
                  disabled={busy}
                  onClick={async () => {
                    wait(true)
                    ref.current?.pause()
                    const old = latest.current
                    latest.current = { ...old, hasAudio: false }
                    if (await flush(true)) {
                      setAudio(undefined)
                      set(latest.current)
                      setConfirmAction('')
                      show('')
                      flash('已刪除錄音副本')
                    } else {
                      latest.current = old
                      setConfirmAction('')
                      show('')
                    }
                    wait(false)
                  }}
                >
                  確認刪除
                </button>
              </div>
            </div>
          ) : confirmAction === 'record' ? (
            <div className="stack">
              <p className="warn">
                {driveConnected && m.driveSyncId
                  ? '確定刪除整筆紀錄？也會一併刪除 Google 雲端硬碟「聽記／系統同步資料（請勿手動刪除）」中的同步檔（不會刪除你的原音或匯出檔），刪除後無法復原。'
                  : '確定刪除整筆紀錄？刪除後無法復原。'}
              </p>
              <div className="row exportButtons">
                <button
                  className="alt"
                  disabled={busy}
                  onClick={() => setConfirmAction('')}
                >
                  取消
                </button>
                <button
                  className="primary"
                  disabled={busy}
                  onClick={async () => {
                    wait(true)
                    ref.current?.pause()
                    try {
                      if (await flush()) await erase()
                    } catch (e) {
                      err((e as Error).message)
                      flash((e as Error).message)
                    } finally {
                      wait(false)
                      setConfirmAction('')
                      show('')
                    }
                  }}
                >
                  確認刪除
                </button>
              </div>
            </div>
          ) : (
            <div className="stack">
              {audio && (
                <button
                  className="alt danger"
                  disabled={busy}
                  onClick={() => setConfirmAction('audio')}
                >
                  刪除錄音副本
                </button>
              )}
              <button
                className="alt danger"
                disabled={busy}
                onClick={() => setConfirmAction('record')}
              >
                <Trash2 />
                刪除整筆紀錄
              </button>
            </div>
          )}
        </Modal>
      )}
    </main>
  )
}
