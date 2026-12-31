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
  X,
  Copy,
  MoreHorizontal,
  CloudUpload,
  ExternalLink,
} from 'lucide-react'
import { MODE_OPTIONS, type Memo, type ModelMode, stamp } from './model'
import { save } from './db'
import {
  type Selection,
  baseName,
  build,
  hasWords,
} from './exports'
import { sliceSummary, nextUnfinished } from './gemini'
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
function OutputActions({
  m, flush, onSaveToDrive,
}: {
  m: Memo
  flush: () => Promise<boolean>
  onSaveToDrive?: Props['onSaveToDrive']
}) {
  const [selection, select] = useState<Selection>({ words: true, notes: false })
  const [open, setOpen] = useState(false)
  const [busy, wait] = useState(false)
  const [msg, say] = useState('')
  const [links, setLinks] = useState<{ name: string; webViewLink?: string }[]>([])
  const words = hasWords(m)
  const notes = !!m.notes.trim()
  const chosen = { words: selection.words && words, notes: selection.notes && notes }
  const disabled = busy || !(chosen.words || chosen.notes)
  const choose = (key: keyof Selection) => {
    select({ ...selection, [key]: !selection[key] })
    setLinks([])
    say('')
  }
  function selected() {
    void flush()
    return build(m, chosen)
  }
  function downloadAll() {
    const { files } = selected()
    files.forEach(download)
    if (files.length > 1) {
      say('若瀏覽器只下載一份，可在這裡分別下載。')
      setOpen(true)
    } else say('已要求下載 ' + files[0].name)
  }
  async function share() {
    const { files, text } = selected()
    try {
      if (typeof navigator.share === 'function' && navigator.canShare?.({ files })) {
        await navigator.share({ files, title: baseName(m) })
        return
      }
      if (text && typeof navigator.share === 'function') {
        await navigator.share({ text, title: baseName(m) })
        return
      }
    } catch (e) {
      if ((e as Error).name === 'AbortError') return
    }
    say('此裝置無法直接分享所選檔案，請先下載或存到雲端硬碟。')
    setOpen(true)
  }
  async function saveDrive() {
    if (!onSaveToDrive || disabled) return
    const { files } = selected()
    wait(true)
    say('正在儲存…')
    setLinks([])
    try {
      const result = await onSaveToDrive(files)
      setLinks(result)
      say('已存到 Google 雲端硬碟「聽記」。')
    } catch (e) {
      say((e as Error).message || '儲存失敗，請重試。')
    } finally {
      wait(false)
    }
  }
  function checks() {
    return (
      <div className="outputChoices" role="group" aria-label="匯出內容">
        <label><input type="checkbox" checked={chosen.words} disabled={!words || busy}
          onChange={() => choose('words')} />逐字稿</label>
        <label><input type="checkbox" checked={chosen.notes} disabled={!notes || busy}
          onChange={() => choose('notes')} />會議統整</label>
      </div>
    )
  }
  const output = useMemo(
    () => open ? build(m, { words: selection.words && words, notes: selection.notes && notes }) : null,
    [open, m, selection, words, notes],
  )
  return (
    <>
      <div className="actions outputBar">
        {checks()}
        {!open && msg && <small role="status">{msg}</small>}
        <div className="outputButtons">
          <button type="button" className="alt quickBtn" disabled={disabled} onClick={downloadAll}>
            <Download />下載
          </button>
          <button type="button" className="alt quickBtn" disabled={disabled} onClick={share}>
            <Share2 />分享
          </button>
          <button type="button" className="primary" disabled={disabled}
            onClick={() => { say(''); setLinks([]); setOpen(true) }}>
            <FileText />匯出
          </button>
        </div>
      </div>
      {open && output && (
        <Modal title="匯出" close={() => { if (!busy) { setOpen(false); say('') } }}>
          {checks()}
          {chosen.notes && m.stale && <p className="warn">逐字稿已修改，請核對統整。</p>}
          {output.files.map((f) => (
            <button key={f.name} className="link fileDownload" disabled={busy} onClick={() => download(f)}>
              <Download />{f.name}
            </button>
          ))}
          <div className="row exportButtons">
            <button className="primary" disabled={disabled} onClick={downloadAll}><Download />下載</button>
            <button className="alt" disabled={disabled} onClick={share}><Share2 />分享</button>
          </div>
          {onSaveToDrive && (
            <button className="alt full driveSaveBtn" disabled={disabled} onClick={saveDrive}>
              <CloudUpload />存到 Google 雲端硬碟
            </button>
          )}
          {output.text && (
            <button className="link" disabled={busy} onClick={async () => {
              try {
                await navigator.clipboard.writeText(output.text)
                say('已複製文字')
              } catch { say('無法複製，請改用下載。') }
            }}><Copy />複製文字</button>
          )}
          {msg && <p className="muted" role="status">{msg}</p>}
          {links.map((link) => link.webViewLink && (
            <a className="driveFolderLink" key={link.webViewLink} href={link.webViewLink}
               target="_blank" rel="noopener noreferrer"><ExternalLink />{link.name}</a>
          ))}
        </Modal>
      )}
    </>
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
  function flash(message: string) {
    setToast(message)
    clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(''), 2600)
  }
  useEffect(() => () => clearTimeout(toastTimer.current), [])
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
    saved = useRef(initial)
  const [busy, wait] = useState(false)
  function update(next: Memo) {
    latest.current = next
    set(next)
    info('儲存中…')
  }
  function flush(clear = false, original?: Blob) {
    const target = latest.current
    return (queue.current = queue.current.then(async () => {
      if (target === saved.current && !clear && !original) return true
      try {
        const row = await save(
          { ...target, revision: rev.current },
          clear ? null : original,
        )
        rev.current = row.revision
        saved.current = target
        if (target === latest.current) {
          info('已存於此瀏覽器')
          err('')
        }
        if (onSyncMemo && !target.demo) {
          void onSyncMemo({ ...target, ...row })
            .then((syncId) => {
              if (syncId) {
                latest.current = { ...latest.current, driveSyncId: syncId }
                if (target === latest.current) info('已同步至「聽記」資料夾')
              }
            })
            .catch(() => {})
        }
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
          onChange={(e) => update({ ...m, name: e.target.value })}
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
                onError={() => err('此瀏覽器無法播放原音，仍可閱讀文字。')}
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
                      update({ ...latest.current, hasAudio: true })
                      await flush(false, loaded)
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
            const index = nextUnfinished(m.slices)
            const failed = m.slices?.[index]?.failure
            if (remaining <= 0) return null
            const quotaHit = isQuotaMessage(m.warning)
            return (
              <div className="resumeBar" role="alert">
                <div className="resumeText">
                  <b>{failed ? '第 ' + (index + 1) + ' 段未完成，已暫停' : '轉寫已暫停'}</b>
                  <span>
                    已完成 {counts!.ready} / {counts!.total} 段，尚餘 {remaining} 段未完成
                  </span>
                  <span className="muted">
                    {quotaHit
                      ? `若為每日額度上限，預計於 ${formatResetTime()}（太平洋 00:00）重置；屆時可回來續傳。`
                      : failed || '可從未完成的段落繼續。'}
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
                        wait(true)
                        if (await flush())
                          onRetryRemaining({ ...latest.current, revision: rev.current }, mode)
                        wait(false)
                      }}
                    >
                      {failed ? '重新轉寫第 ' + (index + 1) + ' 段' : '從第 ' + (index + 1) + ' 段繼續'}
                    </button>
                  </div>
                ) : (
                  <span className="muted">找不到原始錄音，無法續傳</span>
                )}
                <button className="link" disabled={busy || !!initialError} onClick={async () => {
                  if (await flush()) back()
                }}>稍後繼續</button>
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
                  update({ ...m, notes: e.target.value, stale: false })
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
          <OutputActions m={m} flush={flush} onSaveToDrive={driveConnected ? onSaveToDrive : undefined} />
        </section>
      </div>
      {toast && (
        <div id="toast" role="status" aria-live="polite">
          {toast}
        </div>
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
                    await flush()
                    await erase()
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
