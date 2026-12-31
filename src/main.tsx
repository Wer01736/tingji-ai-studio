import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  History,
  Settings2,
  ChevronRight,
  ChevronLeft,
  FolderOpen,
  Lock,
  AudioLines,
  Play,
  CircleHelp,
  KeyRound,
} from 'lucide-react'
import { art } from './art'
import { SegmentProgress } from './RecordingPanels'
import { cacheAudio, getMemo, list, readAudio, save, remove } from './db'
import { syncRecord, syncRecords, type SyncSession } from './sync'
import { versionOf } from './syncVersion'
import {
  consolidate,
  maybeAutoSummarize,
  nextUnfinished,
  poll,
  retryFailed,
  sliceSummary,
  submit,
  transcriptText,
} from './gemini'
import * as vault from './vault'
import Editor, { Modal, useURL } from './Editor'
import {
  COOLDOWN_SECONDS,
  INTERVALS,
  validInterval,
  type Slice,
  MODE_OPTIONS,
  estimateQuota,
  newMemo,
  parseOutput,
  sampleText,
  stamp,
  type Memo,
  type ModelMode,
} from './model'
import { formatResetTime, isQuotaMessage } from './quota'
import {
  driveConfigured,
  clearGoogleToken,
  initGoogleAuth,
  signInGoogle,
  signOutGoogle,
} from './googleAuth'
import {
  DRIVE_FOLDER_NAME,
  DRIVE_GLOSSARY_FILENAME,
  DriveAuthError,
  DriveSyncConflict,
  clearDriveFolderCache,
  deleteDriveFile,
  downloadDriveFile,
  ensureDriveFolders,
  readDriveGlossaryFile,
  readDriveMemo,
  uploadFileToDriveFolder,
  type DriveFolders,
} from './drive'
import {
  DEFAULT_ENGINEERING_TERMS,
  DEFAULT_USER_PROMPT,
  MAX_CUSTOM_PROMPT_LENGTH,
  MAX_TERMS_LENGTH,
  getCustomPrompt,
  getTerms,
  mergeTerms,
  saveCustomPrompt,
  saveTerms,
} from './prompts'
import { DrivePickerModal, GoogleSignInButton } from './DriveUI'
import type { User } from 'firebase/auth'
import './style.css'

const banner = { __html: art() }
const modeKey = 'tingji.mode.v1'
let volatileMode: ModelMode | undefined
const isMode = (v: unknown): v is ModelMode =>
  MODE_OPTIONS.some((o) => o.id === v)
function getMode(): ModelMode {
  if (volatileMode) return volatileMode
  try {
    const saved = localStorage.getItem(modeKey)
    if (isMode(saved)) return saved
  } catch {}
  return 'transcribe'
}
function saveMode(value: ModelMode) {
  try {
    localStorage.setItem(modeKey, value)
    volatileMode = undefined
  } catch {
    volatileMode = value
  }
}
function message(e: unknown) {
  return e instanceof Error ? e.message : '未完成，請稍後再試。'
}
async function sample() {
  const r = await fetch('/sample.m4a')
  if (!r.ok) throw Error('無法載入範例音檔。')
  return new File([await r.blob()], '聽記測試.m4a', { type: 'audio/mp4' })
}
const intervalKey = 'tingji.segmentInterval.v1'
let memoryInterval: number | undefined
function getInterval() {
  if (memoryInterval !== undefined) return memoryInterval
  try {
    const saved = localStorage.getItem(intervalKey)
    if (saved?.trim()) return validInterval(Number(saved))
  } catch {}
  return COOLDOWN_SECONDS
}
function saveInterval(seconds: number) {
  try {
    localStorage.setItem(intervalKey, String(seconds))
    memoryInterval = undefined
  } catch {
    memoryInterval = seconds
  }
}
function IntervalSetting() {
  const [seconds, setSeconds] = useState(getInterval)
  const change = (value: number) => {
    setSeconds(value)
    saveInterval(value)
  }
  return (
    <div className="dict intervalSetting">
      <div className="intervalRow">
        <span>段落間隔</span>
        <div className="intervalScale">
          <input
            type="range" aria-label="段落間隔" aria-valuetext={seconds + ' 秒'}
            min={0} max={INTERVALS.length - 1} step={1}
            value={INTERVALS.indexOf(seconds as typeof INTERVALS[number])}
            onChange={(e) => change(INTERVALS[e.target.valueAsNumber])}
          />
          <div aria-hidden="true">
            {INTERVALS.map((v) => <span key={v} className={v === seconds ? 'selected' : ''}>{v}</span>)}
          </div>
        </div>
        <output>{seconds} 秒</output>
        <select className="modeSelect" aria-label="段落間隔" value={seconds}
          onChange={(e) => change(Number(e.target.value))}>
          {INTERVALS.map((v) => <option key={v} value={v}>{v} 秒</option>)}
        </select>
      </div>
      <div className="hint">從上一段開始上傳起算。0 秒代表轉寫完成後直接接下一段。</div>
    </div>
  )
}

function Settings({
  active,
  mode,
  setMode,
  focusPrompt,
  change,
  close,
}: {
  active: boolean
  mode: ModelMode
  setMode: (m: ModelMode) => void
  focusPrompt?: boolean
  change: (k: string) => void
  close: () => void
}) {
  const [has, hasKey] = useState(vault.remembered),
    [replace, replacing] = useState(false)
  const [key, setKey] = useState(''),
    [pass, setPass] = useState(''),
    [remember, keep] = useState(false)
  const [terms, edit] = useState(getTerms()),
    [customPrompt, editPrompt] = useState(getCustomPrompt()),
    [importInfo, setImportInfo] = useState(''),
    [warn, say] = useState(''),
    [busy, setBusy] = useState(false),
    [confirmRemove, setConfirmRemove] = useState(false)
  const glossaryPicker = useRef<HTMLInputElement>(null)
  const promptSectionRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (focusPrompt) {
      promptSectionRef.current?.scrollIntoView({ block: 'start' })
    }
  }, [focusPrompt])
  const unlock = has && !active && !replace,
    entering = replace || (!has && !active)
  async function importGlossaryFile(f?: File) {
    if (!f) return
    try {
      const text = (await f.text()).replace(/^\uFEFF/, '').trim()
      if (!text) {
        setImportInfo('選取的文字檔為空，未變更詞庫。')
        return
      }
      const next = mergeTerms(terms, text)
      edit(next)
      setImportInfo(`已自「${f.name}」匯入並合併詞庫（共 ${next.split(/\n/).filter(Boolean).length} 條）`)
    } catch {
      setImportInfo('無法讀取此文字檔，請確認為 UTF-8 編碼的 .txt 檔。')
    }
  }
  async function accept() {
    setBusy(true)
    try {
      if (entering) {
        const k = key.trim()
        if (!/^[!-~]{16,500}$/.test(k))
          throw Error('請貼上完整的 API 金鑰。')
        if (remember && pass.length < 10)
          throw Error('密碼需至少 10 個字元。')
        if (remember) await vault.lock(k, pass)
        else vault.forget()
        change(k)
      } else if (unlock) {
        try {
          change(await vault.unlock(pass))
        } catch {
          throw Error('密碼不正確。')
        }
      }
      saveTerms(terms)
      saveCustomPrompt(customPrompt)
      close()
    } catch (e) {
      say(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal close={close} title="設定">
      <p className="muted">
        使用自己的 Gemini API 金鑰。
        <a
          href="https://aistudio.google.com/api-keys"
          target="_blank"
          rel="noreferrer"
        >
          取得金鑰
        </a>
      </p>
      <div className="privacy">
        請確認專案額度與隱私設定；免費層級請勿上傳機密資料。
      </div>
      {entering && (
        <>
          <label>
            API 金鑰
            <input
              type="password"
              aria-label="Gemini API Key"
              autoComplete="off"
              placeholder="貼上金鑰"
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
          </label>
          <label className="accept">
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => keep(e.target.checked)}
            />
            記住金鑰（加密，密碼至少 10 字元）
          </label>
          {!remember && (
            <div className="hint">
              重新整理後需重新輸入{has ? '，並移除已存金鑰' : ''}
            </div>
          )}
        </>
      )}
      {(unlock || remember) && (
        <label>
          {unlock ? '解鎖密碼' : '設定解鎖密碼'}
          <input
            aria-label="解鎖密碼"
            type="password"
            autoComplete="off"
            value={pass}
            onChange={(e) => setPass(e.target.value)}
            placeholder={unlock ? '輸入密碼' : '至少 10 個字元'}
          />
        </label>
      )}
      {!entering && (
        <div className="row">
          {active && <span className="tag">已載入金鑰</span>}
          <button
            className="link"
            onClick={() => {
              setConfirmRemove(false)
              replacing(true)
              setPass('')
            }}
          >
            更換
          </button>
          {confirmRemove ? (
            <>
              <button
                className="link danger"
                onClick={() => {
                  vault.forget()
                  change('')
                  hasKey(false)
                  setKey('')
                  setPass('')
                  setConfirmRemove(false)
                }}
              >
                確認移除
              </button>
              <button
                className="link"
                onClick={() => setConfirmRemove(false)}
              >
                取消
              </button>
            </>
          ) : (
            <button
              className="link danger"
              onClick={() => setConfirmRemove(true)}
            >
              移除
            </button>
          )}
        </div>
      )}
      <label className="dict">
        轉寫模式
        <select
          className="modeSelect"
          aria-label="轉寫模式"
          value={mode}
          onChange={(e) => {
            const next = e.target.value as ModelMode
            setMode(next)
            saveMode(next)
          }}
        >
          {MODE_OPTIONS.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
        <div className="hint">
          {MODE_OPTIONS.find((o) => o.id === mode)?.detail}
        </div>
      </label>
      <IntervalSetting />
      <div className="dict">
        <div className="fieldHead">
          <label htmlFor="termsInput">工程常用詞庫</label>
          <div className="fieldActions">
            <button
              type="button"
              className="link"
              onClick={() => glossaryPicker.current?.click()}
            >
              匯入 .txt
            </button>
            <button
              type="button"
              className="link"
              onClick={() => {
                edit(DEFAULT_ENGINEERING_TERMS)
                setImportInfo('已恢復系統預設工程詞庫')
              }}
            >
              恢復預設
            </button>
          </div>
        </div>
        <input
          ref={glossaryPicker}
          hidden
          type="file"
          aria-label="匯入詞庫文字檔"
          accept=".txt,text/plain"
          onChange={(e) => {
            void importGlossaryFile(e.target.files?.[0])
            e.target.value = ''
          }}
        />
        <textarea
          id="termsInput"
          placeholder="每行一個詞，例如：10 噸、PSI、有粗有細、施工圖"
          rows={4}
          maxLength={MAX_TERMS_LENGTH}
          value={terms}
          onChange={(e) => edit(e.target.value)}
        />
        <div className="hint">
          {importInfo ||
            `已預設工程常用單位與詞彙，可自由增刪或匯入 .txt；若在 Google 雲端硬碟「${DRIVE_FOLDER_NAME}」放入「${DRIVE_GLOSSARY_FILENAME}」，轉寫時會自動合併讀取。`}
        </div>
      </div>
      <div className="dict" ref={promptSectionRef}>
        <div className="fieldHead">
          <label htmlFor="customPromptInput">統整與呈現要求（Prompt）</label>
          <button
            type="button"
            className="link"
            onClick={() => editPrompt(DEFAULT_USER_PROMPT)}
          >
            恢復預設
          </button>
        </div>
        <textarea
          id="customPromptInput"
          placeholder="描述你希望的重點順序、工程關注項目或呈現方式"
          rows={6}
          maxLength={MAX_CUSTOM_PROMPT_LENGTH}
          value={customPrompt}
          onChange={(e) => editPrompt(e.target.value)}
        />
        <div className="hint">
          可依個人或團隊習慣調整整理方式（例如強調的規格項目或排版順序）；繁體字、防腦補、否定詞與異常數字／疑義檢查會由系統底層自動保護。
        </div>
      </div>
      {warn && (
        <p className="warn" role="alert">
          {warn}
        </p>
      )}
      <div className="row exportButtons">
        {!active && (
          <button
            className="alt"
            onClick={() => {
              saveTerms(terms)
              saveCustomPrompt(customPrompt)
              close()
            }}
          >
            儲存詞庫與設定
          </button>
        )}
        <button className="primary" disabled={busy} onClick={accept}>
          {unlock ? '解鎖並儲存' : '儲存'}
        </button>
      </div>
    </Modal>
  )
}
function Preview({
  file,
  active,
  mode,
  setMode,
  start,
  settings,
  reselect,
  close,
}: {
  file: File
  active: boolean
  mode: ModelMode
  setMode: (m: ModelMode) => void
  start: (seconds: number, selectedMode: ModelMode) => void
  settings: () => void
  reselect: () => void
  close: () => void
}) {
  const url = useURL(file),
    [seconds, set] = useState(0),
    [err, say] = useState(''),
    [invalid, setInvalid] = useState<'' | 'unreadable'>('')
  const interval = getInterval()
  const est = seconds && !err ? estimateQuota(seconds, file.size, interval, mode) : null
  const tokenLabel = est
    ? est.audioTokens >= 10000
      ? '約 ' + (est.audioTokens / 10000).toFixed(1) + ' 萬 tokens'
      : '約 ' + est.audioTokens.toLocaleString('zh-TW') + ' tokens'
    : ''
  return (
    <Modal title="確認錄音" close={close}>
      <div className="clipTitle">
        <AudioLines />
        {file.name}
      </div>
      <div id="clipMeta" className="muted">
        {(file.size / 1e6).toFixed(2)} MB　·　
        {invalid === 'unreadable'
          ? '無法讀取'
          : seconds
            ? stamp(seconds)
            : '讀取中…'}
      </div>
      <audio
        id="preview"
        src={url || undefined}
        controls
        playsInline
        preload="metadata"
        onError={() => {
          set(0)
          setInvalid('unreadable')
          say('無法讀取此音檔，請改用可播放的 M4A、MP3 或 WAV。')
        }}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration
          try {
            newMemo(file, d)
            set(d)
            setInvalid('')
            say('')
          } catch (e) {
            set(0)
            setInvalid('unreadable')
            say(message(e))
          }
        }}
      />
      {err && <p className="warn">{err}</p>}
      {est && (
        <div className="estimateBox">
          <div>
            <span>預估音訊量</span>
            <strong>{tokenLabel}（{est.rate}／秒）</strong>
          </div>
          <div>
            <span>分段規劃</span>
            <strong>
              {est.segments} 段
              {est.segments > 1
                ? '（每段約 ' +
                  est.minutesPerSegment +
                  ' 分鐘 · ' +
                  Math.round(est.tokensPerSegment / 1000) +
                  'k tokens）'
                : ''}
            </strong>
          </div>
          <div>
            <span>預估耗時</span>
            <strong>約 {est.estMinutesLow}–{est.estMinutesHigh} 分鐘</strong>
          </div>
          <div className="modeRow">
            <span>轉寫模式</span>
            <select
              aria-label="轉寫模式"
              value={mode}
              onChange={(e) => {
                const next = e.target.value as ModelMode
                setMode(next)
                saveMode(next)
              }}
            >
              {MODE_OPTIONS.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          {est.segments > 1 && (
            <div>
              <span>段落間隔</span>
              <strong>{interval} 秒</strong>
            </div>
          )}
        </div>
      )}
      {!err && (
        <div className="privacy">
          送出後由 Gemini 處理並消耗你的專案額度（實際上限依 AI Studio 帳戶為準），請於 24 小時內回來查看。
        </div>
      )}
      {err ? (
        <button className="primary full" onClick={reselect}>
          <FolderOpen />
          重新選檔
        </button>
      ) : active ? (
        <button
          className="primary full"
          disabled={!seconds}
          onClick={() => start(seconds, mode)}
        >
          上傳並轉寫
        </button>
      ) : (
        <button className="primary full" onClick={settings}>
          <KeyRound />
          輸入金鑰
        </button>
      )}
    </Modal>
  )
}
const activeJob = 'tingji.active.v1'
function remember(id?: string) {
  try {
    if (id) localStorage.setItem(activeJob, id)
    else localStorage.removeItem(activeJob)
  } catch {}
}
function App() {
  const [all, setAll] = useState<Memo[]>([]),
    [history, hist] = useState(false),
    [q, query] = useState('')
  const [key, setKey] = useState(''),
    [modal, show] = useState(''),
    [file, preview] = useState<File>()
  const [reviewPartial, setReviewPartial] = useState(false)
  const [job, set] = useState<Memo>(),
    [blob, audio] = useState<Blob>(),
    [stage, progress] = useState(-1),
    [jobStatus, setJobStatus] = useState(''),
    [segments, setSegments] = useState<{ slices: Slice[]; active: number }>()
  const savingFailure = segments?.active === -1
  const trackSegments = (slices: Slice[], active: number) => setSegments({ slices, active })
  const [error, say] = useState(''),
    [storageError, warn] = useState(''),
    [paused, pause] = useState(false),
    [confirmDeleteJob, setConfirmDeleteJob] = useState(false),
    [mode, setMode] = useState<ModelMode>(() => getMode()),
    [fileDriveId, setFileDriveId] = useState(''),
    [driveUser, setDriveUser] = useState<User | null>(null),
    [driveToken, setDriveToken] = useState<string | null>(null),
    [driveFolders, setDriveFolders] = useState<DriveFolders | null>(null),
    [driveLoading, setDriveLoading] = useState(false),
    [driveSyncing, setDriveSyncing] = useState(false),
    [driveNotice, setDriveNotice] = useState(''),
    [focusPrompt, setFocusPrompt] = useState(false)
  const [recordSyncStatus, setRecordSyncStatus] = useState<Record<string, string>>({})
  const picker = useRef<HTMLInputElement>(null)
  const busy = stage >= 0
  const driveConnected = !!(driveUser && driveToken && driveFolders)
  const driveSession = useRef<SyncSession | null>(null)
  const syncQueue = useRef<Promise<void>>(Promise.resolve())
  const retryTimer = useRef<number>(0)
  const sessionEpoch = useRef(0)
  const explicitLogin = useRef(false)
  const bulkQueued = useRef(false)
  const activeRecord = useRef<string | undefined>(undefined)
  const processing = useRef(false)
  activeRecord.current = job?.id
  processing.current = busy
  function canPull(id: string) {
    return !processing.current && activeRecord.current !== id
  }
  function enqueueDrive<T>(work: () => Promise<T>) {
    const task = syncQueue.current.then(work)
    syncQueue.current = task.then(() => {}, () => {})
    return task
  }
  function clearSession() {
    driveSession.current = null
    bulkQueued.current = false
    setRecordSyncStatus({})
    sessionEpoch.current++
    clearTimeout(retryTimer.current)
    retryTimer.current = 0
  }
  function scheduleSyncRetry() {
    if (!driveSession.current || retryTimer.current) return
    retryTimer.current = window.setTimeout(() => {
      retryTimer.current = 0
      if (!document.hidden && navigator.onLine) void syncFromDrive()
    }, 30000)
  }
  async function refreshSyncState(preserveWarnings = false) {
    const rows = await list()
    setAll(rows)
    const session = driveSession.current
    if (!session) return
    const states = await Promise.all(rows.filter((r) => !r.demo &&
      (!r.syncOwner || r.syncOwner === session.owner)).map(async (r) => [
        r.id,
        r.syncBase && r.syncBase === await versionOf(r) ? '已同步至「聽記」' : '等待雲端同步',
      ] as const))
    if (driveSession.current === session) setRecordSyncStatus((prev) =>
      Object.fromEntries(states.map(([id, status]) => [id,
        preserveWarnings && (prev[id]?.startsWith('同步衝突') || prev[id]?.startsWith('雲端已更新'))
          ? prev[id] : status,
      ])),
    )
  }

  async function refresh(restore = false) {
    try {
      const rows = await list()
      setAll(rows)
      if (restore) {
        let id = ''
        try {
          id = localStorage.getItem(activeJob) || ''
        } catch {}
        const row = rows.find((r) => r.id === id)
        if (row) await open(row)
      }
    } catch {
      say('無法讀取此瀏覽器的儲存空間。請在獨立視窗開啟網址並允許網站資料。')
    }
  }
  function handleDriveExpired() {
    clearSession()
    clearGoogleToken()
    clearDriveFolderCache()
    setDriveToken(null)
    setDriveFolders(null)
    setDriveNotice('Google 雲端硬碟登入已過期，請重新登入。')
    if (modal === 'drive') show('')
  }
  async function syncFromDrive() {
    const session = driveSession.current
    if (!session || bulkQueued.current) return
    bulkQueued.current = true
    return enqueueDrive(async () => {
      if (driveSession.current !== session) return
      setDriveSyncing(true)
      setDriveNotice('')
      try {
        const report = await syncRecords(session, canPull, () => driveSession.current === session)
        if (driveSession.current !== session) return
        await refreshSyncState()
        setRecordSyncStatus((prev) => ({
          ...prev,
          ...Object.fromEntries(report.conflictIds.map((id) => [id, '同步衝突，已保留本機紀錄'])),
          ...Object.fromEntries(report.deferredIds.map((id) => [id, '雲端已更新，請回首頁重新開啟'])),
        }))
        const detail = [
          report.pulled || report.pushed ? `載入 ${report.pulled} 筆、上傳 ${report.pushed} 筆` : '',
          report.conflicts ? `${report.conflicts} 筆有版本衝突，已保留本機內容` : '',
          report.deferred ? `${report.deferred} 筆雲端已更新，請回首頁再開啟該紀錄` : '',
        ].filter(Boolean).join('；')
        setDriveNotice(detail ? `「${DRIVE_FOLDER_NAME}」：${detail}` : `已與「${DRIVE_FOLDER_NAME}」保持同步。`)
        clearTimeout(retryTimer.current)
        retryTimer.current = 0
      } catch (e) {
        if (driveSession.current !== session) return
        if (e instanceof DriveAuthError) handleDriveExpired()
        else {
          setDriveNotice(message(e) + (e instanceof DriveSyncConflict ? '' : '；本機紀錄已保留，將再次同步。'))
          if (!(e instanceof DriveSyncConflict)) scheduleSyncRetry()
        }
      } finally {
        if (driveSession.current === session) bulkQueued.current = false
        setDriveSyncing(false)
      }
    })
  }
  async function initDriveSession(user: User, token: string) {
    clearSession()
    const epoch = sessionEpoch.current
    setDriveLoading(true)
    setDriveNotice('')
    try {
      const folders = await ensureDriveFolders(token, user.uid)
      if (sessionEpoch.current !== epoch) return
      setDriveFolders(folders)
      driveSession.current = { token, folderId: folders.sync.id, owner: user.uid }
      await syncFromDrive()
    } catch (e) {
      if (e instanceof DriveAuthError) handleDriveExpired()
      else setDriveNotice(message(e))
    } finally {
      setDriveLoading(false)
    }
  }
  async function handleGoogleLogin(openPickerAfter = false) {
    clearSession()
    explicitLogin.current = true
    const epoch = sessionEpoch.current
    setDriveLoading(true)
    setDriveNotice('')
    say('')
    try {
      const { user, token } = await signInGoogle()
      setDriveUser(user)
      setDriveToken(token)
      const folders = await ensureDriveFolders(token, user.uid)
      if (sessionEpoch.current !== epoch) return
      setDriveFolders(folders)
      driveSession.current = { token, folderId: folders.sync.id, owner: user.uid }
      await syncFromDrive()
      if (openPickerAfter) show('drive')
    } catch (e) {
      setDriveNotice(
        message(e) || '無法完成 Google 登入，請允許彈出視窗後重試。',
      )
    } finally {
      explicitLogin.current = false
      setDriveLoading(false)
    }
  }
  async function handleGoogleLogout() {
    clearSession()
    clearDriveFolderCache()
    setDriveToken(null)
    setDriveFolders(null)
    setDriveUser(null)
    setDriveNotice('')
    await signOutGoogle().catch(() => {})
  }
  async function syncOneMemo(memo: Memo): Promise<string | undefined> {
    const session = driveSession.current
    if (!session || memo.demo) return undefined
    setRecordSyncStatus((prev) => ({ ...prev, [memo.id]: '同步中…' }))
    return enqueueDrive(async () => {
      if (driveSession.current !== session) return undefined
      try {
        const result = await syncRecord(session, memo.id, canPull)
        if (driveSession.current !== session) return undefined
        await refreshSyncState(true)
        if (result.action === 'deferred') {
          setRecordSyncStatus((prev) => ({ ...prev, [memo.id]: '雲端已更新，請回首頁重新開啟' }))
        }
        return result.syncId
      } catch (e) {
        if (driveSession.current !== session) return undefined
        setRecordSyncStatus((prev) => ({
          ...prev, [memo.id]: e instanceof DriveSyncConflict ? '同步衝突，已保留本機紀錄' : '等待雲端同步',
        }))
        if (e instanceof DriveAuthError) handleDriveExpired()
        else {
          setDriveNotice(message(e))
          if (!(e instanceof DriveSyncConflict)) scheduleSyncRetry()
        }
        return undefined
      }
    })
  }
  async function deleteRecord(id: string) {
    await enqueueDrive(async () => {
      const current = await getMemo(id)
      if (!current) return
      const session = driveSession.current
      if (current.driveSyncId) {
        if (!session || (current.syncOwner && current.syncOwner !== session.owner))
          throw Error('請先登入原本的 Google 帳號，再刪除同步紀錄。')
        const remote = await readDriveMemo(session.token, session.folderId, id)
        if (remote && remote.memo.driveSyncId !== current.driveSyncId) throw new DriveSyncConflict()
        if (remote && (!current.syncBase || current.syncBase !== await versionOf(remote.memo)))
          throw new DriveSyncConflict('雲端紀錄已更新，請先同步確認再刪除。')
        if (remote) await deleteDriveFile(session.token, current.driveSyncId)
      }
      await remove(id)
    })
  }
  // persist queues the Drive write. Keep the ID without saving a second copy.
  async function saveProgress(m: Memo, original?: Blob) {
    const saved = await persist(m, m.revision ? undefined : original)
    if (!saved.demo && saved.revision) remember(saved.id)
    return saved
  }
  async function saveFilesToDrive(files: File[]) {
    if (!driveToken || !driveFolders) throw Error('請先登入 Google 雲端硬碟。')
    const results: { name: string; webViewLink?: string }[] = []
    for (const f of files) {
      try {
        results.push(
          await uploadFileToDriveFolder(driveToken, driveFolders.root.id, f),
        )
      } catch (e) {
        if (e instanceof DriveAuthError) handleDriveExpired()
        if (results.length) throw Error('已儲存 ' + results.map(r => r.name).join('、') +
          '。未儲存 ' + f.name + '，請只勾選該檔重試。')
        throw e
      }
    }
    return results
  }
  async function loadAudioFromDrive(driveAudioId: string): Promise<Blob | undefined> {
    if (!driveToken) throw Error('請先登入 Google 雲端硬碟。')
    try {
      const downloaded = await downloadDriveFile(driveToken, {
        id: driveAudioId,
        name: job?.filename || 'audio.m4a',
        mimeType: job?.mime || 'audio/mp4',
        size: 0,
      })
      if (job) {
        await cacheAudio(job.id, downloaded).catch(() => {})
        audio(downloaded)
      }
      return downloaded
    } catch (e) {
      if (e instanceof DriveAuthError) handleDriveExpired()
      throw e
    }
  }
  useEffect(() => {
    void refresh(true)
    const unsubscribe = initGoogleAuth(({ user, token }) => {
      // The explicit popup handler owns credential setup and picker opening.
      // Avoid racing its folder setup with the auth listener.
      if (explicitLogin.current && user) return
      setDriveUser(user)
      setDriveToken(token)
      if (!token) {
        clearSession()
        setDriveFolders(null)
        return
      }
      if (user) void initDriveSession(user, token)
    })
    return unsubscribe
  }, [])
  useEffect(() => {
    const wake = () => {
      if (!document.hidden && navigator.onLine && driveSession.current) void syncFromDrive()
    }
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('pageshow', wake)
    window.addEventListener('online', wake)
    return () => {
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('pageshow', wake)
      window.removeEventListener('online', wake)
      clearTimeout(retryTimer.current)
    }
  }, [])
  useEffect(() => {
    if (!busy) return
    const guard = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [busy])
  function home() {
    setReviewPartial(false)
    remember()
    show('')
    preview(undefined)
    hist(false)
    activeRecord.current = undefined
    set(undefined)
    audio(undefined)
    say('')
    warn('')
    pause(false)
    setConfirmDeleteJob(false)
    if (driveSession.current) void syncFromDrive()
    else void refresh()
  }
  async function open(j: Memo) {
    say('')
    warn('')
    pause(false)
    try {
      if (driveSession.current && !j.demo) await syncOneMemo(j)
      j = (await getMemo(j.id)) || j
      const src = await readAudio(j.id).catch(() => undefined)
      audio(src)
      activeRecord.current = j.id
      set(j)
      if (!j.demo) remember(j.id)
      if (j.hasAudio && !src && !j.driveAudioId) say('找不到原始錄音，仍可讀取文字。')
    } catch {
      say('此裝置無法載入錄音。')
    }
  }
  // Every successful content checkpoint uses this one path: submission,
  // background receipt, retry and final summary. Only durable rows are queued.
  async function persist(j: Memo, f?: Blob) {
    let saved: Memo | undefined
    try {
      saved = await save(j, f)
      warn('')
    } catch {
      if (f) {
        try {
          saved = await save({ ...j, hasAudio: false })
          warn('空間不足，僅保存文字與工作編號，請保留原音。')
        } catch { /* report unsaved state below */ }
      }
      if (!saved) {
        warn('紀錄尚未寫入此裝置。請保持頁面開啟，完成後先匯出。')
        setRecordSyncStatus((prev) => ({ ...prev, [j.id]: '本次內容尚未同步' }))
        return j
      }
    }
    if (!saved.demo) void syncOneMemo(saved)
    return saved
  }
  async function resolveEffectiveTerms(): Promise<string> {
    const base = getTerms()
    if (!driveToken || !driveFolders) return base
    try {
      const remote = await readDriveGlossaryFile(driveToken, driveFolders.root.id)
      return remote ? mergeTerms(base, remote) : base
    } catch (e) {
      if (e instanceof DriveAuthError) handleDriveExpired()
      return base
    }
  }
  async function run(
    f: File,
    d: number,
    demo: boolean,
    selectedMode: ModelMode = mode,
    driveAudioId = '',
  ) {
    progress(0)
    setJobStatus('')
    preview(undefined)
    setFileDriveId('')
    say('')
    warn('')
    pause(false)
    try {
      const m = newMemo(f, d, demo)
      if (!demo) {
        m.mode = selectedMode
        m.syncOwner = driveSession.current?.owner
        if (driveAudioId) m.driveAudioId = driveAudioId
      }
      const terms = demo ? '' : await resolveEffectiveTerms()
      const customPrompt = demo ? '' : getCustomPrompt()
      const checkpoint = (j: Memo) => saveProgress(j, f)
      const next = demo
        ? { ...m, ...parseOutput(sampleText, d), phase: 'ready' as const }
        : await submit(m, f, key, terms, progress, checkpoint, {
            mode: selectedMode,
            cooldownMs: getInterval() * 1000,
            onSlices: trackSegments,
            customPrompt,
            onStatus: setJobStatus,
          })
      audio(f)
      let saved = await checkpoint(next)
      if (!demo && saved.phase === 'ready' && !saved.slices) {
        progress(1)
        const summarized = await maybeAutoSummarize(saved, key, terms, setJobStatus, customPrompt)
        if (summarized !== saved) saved = await persist(summarized)
      }
      set(saved)
    } catch (e) {
      say(message(e) + ' 請先確認用量，避免重複送件。')
    } finally {
      progress(-1)
      setSegments(undefined)
      setJobStatus('')
    }
  }
  async function retry(target: Memo, selectedMode: ModelMode = mode) {
    if (!key) {
      show('settings')
      return
    }
    const retryAudio = blob || await readAudio(target.id).catch(() => undefined)
    if (!retryAudio) {
      say('找不到原始錄音，請重新選擇檔案。')
      return
    }
    setReviewPartial(false)
    const counts = sliceSummary(target.slices)
    progress(counts.total ? counts.ready / counts.total : 0)
    setJobStatus('')
    say('')
    warn('')
    pause(false)
    try {
      const terms = await resolveEffectiveTerms()
      const customPrompt = getCustomPrompt()
      const checkpoint = (j: Memo) => saveProgress(j)
      const next = await retryFailed(
        target,
        retryAudio,
        key,
        terms,
        progress,
        checkpoint,
        {
          mode: selectedMode,
          cooldownMs: getInterval() * 1000,
          onSlices: trackSegments,
          customPrompt,
          onStatus: setJobStatus,
        },
      )
      let saved = await checkpoint(next)
      if (saved.phase === 'ready' && !saved.slices) {
        progress(1)
        const summarized = await maybeAutoSummarize(saved, key, terms, setJobStatus, customPrompt)
        if (summarized !== saved) saved = await persist(summarized)
      }
      set(saved)
    } catch (e) {
      say(message(e))
    } finally {
      progress(-1)
      setSegments(undefined)
      setJobStatus('')
    }
  }
  useEffect(() => {
    if (busy || job?.phase !== 'running' || !key || paused) return
    const current = job
    let stopped = false,
      pending = false,
      tid = 0,
      attempts = 0
    function schedule(delay: number) {
      clearTimeout(tid)
      if (!stopped && !document.hidden) tid = window.setTimeout(loop, delay)
    }
    async function loop() {
      if (stopped || pending || document.hidden) return
      pending = true
      try {
        const next = await poll(current, key)
        if (stopped) return
        attempts = 0
        say('')
        if (next === current) schedule(12000)
        else {
          const received = await persist(next)
          if (stopped) return
          const finalNext = received.phase === 'ready' && !received.slices
            ? await maybeAutoSummarize(
                received, key, await resolveEffectiveTerms(), undefined, getCustomPrompt(),
              )
            : received
          if (stopped) return
          const result = finalNext === received ? received : await persist(finalNext)
          if (!stopped) set(result)
        }
      } catch (e) {
        if (!stopped && !document.hidden) {
          if (
            ++attempts < 3 &&
            (e instanceof TypeError ||
              (e instanceof DOMException && e.name === 'TimeoutError') ||
              !navigator.onLine)
          ) {
            say('連線中斷，將再次查詢原工作。')
            schedule(6000)
          } else {
            pause(true)
            say(message(e))
          }
        }
      } finally {
        pending = false
      }
    }
    const wake = () => schedule(0)
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('pageshow', wake)
    window.addEventListener('online', wake)
    schedule(1200)
    return () => {
      stopped = true
      clearTimeout(tid)
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('pageshow', wake)
      window.removeEventListener('online', wake)
    }
  }, [busy, job, key, paused])
  function select(f?: File, driveAudioId = '') {
    if (!f) return
    say('')
    if (!/\.(m4a|mp3|wav)$/i.test(f.name) || !f.size || f.size > 1024 ** 3)
      return say('請選擇 1 GB 內的 M4A、MP3 或 WAV。')
    setFileDriveId(driveAudioId)
    preview(f)
  }
  const editor = job?.phase === 'ready' && (!job.slices?.length || reviewPartial)
  const failedSegment = job?.slices?.findIndex((part) => !!part.failure) ?? -1
  useEffect(() => {
    if (busy || failedSegment < 0) return
    const before = document.title
    document.title = '第 ' + (failedSegment + 1) + ' 段未完成｜聽記'
    return () => { document.title = before }
  }, [busy, failedSegment])
  const showList = all
    .filter((x) => (!driveUser || !x.syncOwner || x.syncOwner === driveUser.uid) &&
      (!history || x.name.toLowerCase().includes(q.toLowerCase())))
    .slice(0, history ? undefined : 3)
  const records = showList.map((m) => (
    <button key={m.id} className="file" onClick={() => open(m)}>
      <AudioLines />
      <div>
        <strong>{m.name || '未命名錄音'}</strong>
        <small>
          {new Date(m.created).toLocaleString('zh-TW', {
            month: 'numeric',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          })}{' '}
          · {stamp(m.duration)} ·{' '}
          {m.demo
            ? '範例'
            : (() => {
                const c = m.slices?.length ? sliceSummary(m.slices) : null
                if (c && c.ready > 0 && (c.failed > 0 || c.pending > 0))
                  return `已完成 ${c.ready} / ${c.total} 段`
                if (m.phase === 'running') return '待收件'
                if (m.phase === 'failed') return '未完成'
                if (m.warning) return '需核對'
                return '已完成'
              })()}
        </small>
      </div>
      <ChevronRight />
    </button>
  ))
  const settings = (scrollPrompt = false) => {
    setFocusPrompt(scrollPrompt)
    show('settings')
  }
  return (
    <div
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        if (!busy && !job && !modal && !file && !history)
          select(e.dataTransfer.files[0])
      }}
    >
      <header>
        <div className="bar">
          <div className="brand row">
            <img src="/icon.svg" width="34" alt="" />
            聽記
          </div>
          <div className="row">
            {!busy && !job && (
              <button
                className="link"
                onClick={() => {
                  hist(!history)
                  query('')
                  void refresh()
                }}
              >
                {history ? (
                  <>
                    <ChevronLeft />
                    首頁
                  </>
                ) : (
                  <>
                    <History />
                    我的紀錄
                  </>
                )}
              </button>
            )}
            <button
              className="icon"
              id="help"
              aria-label="使用說明"
              onClick={() => show('help')}
            >
              <CircleHelp />
            </button>
            {!busy && (
              <button
                className="icon"
                aria-label="設定"
                onClick={() => settings(false)}
              >
                <Settings2 />
              </button>
            )}
          </div>
        </div>
      </header>
      {error && (
        <div className="error" role="alert">
          {error}
          <button aria-label="關閉訊息" onClick={() => say('')}>
            ×
          </button>
        </div>
      )}
      {busy ? (
        <main id="job" className="page">
          <div id="jobBox">
            <SegmentProgress
              running={!savingFailure}
              stage={savingFailure ? undefined : stage}
              heading={savingFailure ? '轉寫失敗，已暫停' :
                stage < 1 ? '轉寫進度 ' + Math.floor(stage * 100) + '%' : '處理中…'}
              status={savingFailure ? '正在儲存進度…' : jobStatus || '完成前請勿關閉視窗'}
              slices={segments?.slices}
              active={segments?.active}
            />
            {storageError && <p role="alert" className="warn">{storageError}</p>}
            {jobStatus && <p className="muted">完成前請勿關閉視窗</p>}
          </div>
        </main>
      ) : job && editor ? (
        <Editor
          key={job.id + ':' + job.revision}
          initial={job}
          source={blob}
          initialError={storageError}
          syncStatus={driveConnected && !job.demo ? recordSyncStatus[job.id] || '等待雲端同步' : undefined}
          hasKey={!!key}
          mode={mode}
          setMode={(next) => {
            setMode(next)
            saveMode(next)
          }}
          openSettings={() => settings(false)}
          openPromptSettings={() => settings(true)}
          onRetryRemaining={(current, selectedMode) =>
            void retry(current, selectedMode)
          }
          consolidate={
            key
              ? async (currentMemo) => {
                  const fullText = transcriptText(currentMemo)
                  const useTranscript =
                    !!fullText && fullText.length <= 115000
                  const payload = useTranscript
                    ? fullText
                    : currentMemo.notes.trim() || fullText
                  const effectiveTerms = await resolveEffectiveTerms()
                  return consolidate(payload, key, effectiveTerms, {
                    kind: useTranscript ? 'transcript' : 'notes',
                    mode:
                      currentMemo.mode === 'lite'
                        ? 'lite'
                        : currentMemo.mode === 'helium'
                          ? 'helium'
                          : 'flash',
                    customPrompt: getCustomPrompt(),
                  })
                }
              : undefined
          }
          back={home}
          driveConnected={driveConnected}
          onSaveToDrive={driveConnected ? saveFilesToDrive : undefined}
          onSyncMemo={driveConnected ? syncOneMemo : undefined}
          onLoadDriveAudio={driveConnected ? loadAudioFromDrive : undefined}
          erase={async () => {
            await deleteRecord(job.id)
            home()
          }}
        />
      ) : job ? (
        (() => {
          const counts = job.slices?.length ? sliceSummary(job.slices) : null
          const unfinished = nextUnfinished(job.slices)
          const canRetry = job.phase !== 'running' && (job.phase === 'failed' || unfinished >= 0)
          const checking = job.phase === 'running' && !!key && !paused
          const failed = !!job.slices?.[unfinished]?.failure
          const heading = canRetry
            ? unfinished >= 0
              ? '第 ' + (unfinished + 1) + (failed ? ' 段失敗，已暫停' : ' 段尚未送出')
              : '轉寫未完成'
            : checking ? '查詢轉寫進度' : '已暫停查詢'
          return (
            <main className="page">
              <div id="jobBox">
                <SegmentProgress
                  running={checking}
                  heading={heading}
                  status={counts ? job.name + ' · 已完成 ' + counts.ready + ' / ' + counts.total + ' 段' : job.name}
                  slices={job.slices}
                />
                {canRetry && !job.hasAudio && !job.driveAudioId && <p className="warn">尚未保存原音，請保留原始錄音以便續傳。</p>}
                {storageError && <p role="alert" className="warn">{storageError}</p>}
                {job.warning && !counts?.failed && !counts?.pending && (
                  <p role="alert" className="warn jobWarn">{job.warning}</p>
                )}
                {driveConnected && recordSyncStatus[job.id] && (
                  <p className="muted" role="status">{recordSyncStatus[job.id]}</p>
                )}
                {isQuotaMessage(job.warning) && (
                  <p className="muted resetHint">
                    若為每日額度上限，預計於 <b>{formatResetTime()}</b>（太平洋時間 00:00）重置；
                    {counts && counts.ready > 0
                      ? '已完成段落已保留，'
                      : ''}
                    屆時可開啟此紀錄繼續處理剩餘段落。
                  </p>
                )}
                <div className="stack">
                  {job.phase === 'running' &&
                    (!key ? (
                      <button
                        className="primary"
                        onClick={() => settings(false)}
                      >
                        輸入金鑰繼續
                      </button>
                    ) : paused ? (
                      <button
                        className="primary"
                        onClick={() => {
                          say('')
                          pause(false)
                        }}
                      >
                        重新查詢
                      </button>
                    ) : (
                      <p className="tag">查詢中…</p>
                    ))}
                  {canRetry &&
                    (!key ? (
                        <button
                          className="primary"
                          onClick={() => settings(false)}
                        >
                          輸入金鑰繼續
                        </button>
                    ) : blob ? (
                      <button className="primary" onClick={() => retry(job, mode)}>
                        {unfinished < 0 ? '重試失敗段' : failed
                          ? '重新轉寫第 ' + (unfinished + 1) + ' 段'
                          : '從第 ' + (unfinished + 1) + ' 段繼續'}
                      </button>
                    ) : (
                      <>
                        {job.driveAudioId && driveConnected ? (
                          <button className="alt" disabled={driveLoading} onClick={async () => {
                            setDriveLoading(true)
                            try {
                              await loadAudioFromDrive(job.driveAudioId!)
                              say('')
                            } catch (e) { say(message(e)) }
                            finally { setDriveLoading(false) }
                          }}>
                            <FolderOpen />
                            {driveLoading ? '載入中…' : '從「聽記」載入原音'}
                          </button>
                        ) : (
                          <>
                            <p className="muted">找不到原始錄音，請重新選檔</p>
                            <button className="alt" onClick={() => {
                              home()
                              setTimeout(() => picker.current?.click(), 0)
                            }}>
                              <FolderOpen />重新選檔
                            </button>
                          </>
                        )}
                      </>
                    ))}
                  <button className="alt" onClick={home} disabled={!!storageError && canRetry}>
                    {canRetry ? '稍後繼續' : '回首頁'}
                  </button>
                  {canRetry && !storageError && <p className="muted">進度已儲存，可從「我的紀錄」接續。</p>}
                  {canRetry && key && blob && (
                    <label className="retryMode">
                      重試使用模型
                      <select className="modeSelect" value={mode}
                        onChange={(e) => {
                          const next = e.target.value as ModelMode
                          setMode(next)
                          saveMode(next)
                        }}>
                        {MODE_OPTIONS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                      </select>
                    </label>
                  )}
                  {job.phase === 'ready' && (
                    <button className="link" onClick={() => setReviewPartial(true)}>檢視已收到的文字</button>
                  )}
              {confirmDeleteJob ? (
                <div className="row exportButtons">
                  <button
                    className="alt"
                    onClick={() => setConfirmDeleteJob(false)}
                  >
                    取消
                  </button>
                  <button
                    className="primary"
                    onClick={async () => {
                      setConfirmDeleteJob(false)
                      try {
                        await deleteRecord(job.id)
                        home()
                      } catch (e) {
                        say(message(e))
                      }
                    }}
                  >
                    確認刪除
                  </button>
                </div>
              ) : (
                <button
                  className="link danger"
                  onClick={() => setConfirmDeleteJob(true)}
                >
                  刪除紀錄
                </button>
              )}
                </div>
              </div>
            </main>
          )
        })()
      ) : history ? (
        <main className="page">
          <div className="row spread">
            <h1>我的紀錄</h1>
            {driveConnected && (
              <button
                type="button"
                className="link"
                disabled={driveSyncing}
                onClick={() => void syncFromDrive()}
              >
                {driveSyncing ? '同步中…' : '立即同步'}
              </button>
            )}
          </div>
          <p className="muted">
            {driveConnected
              ? `已連接 Google 雲端硬碟「${DRIVE_FOLDER_NAME}」資料夾（跨裝置同步）`
              : driveConfigured ? '僅儲存在此瀏覽器 · 登入 Google 雲端硬碟可跨裝置同步' : '僅儲存在此瀏覽器 · 請定期匯出備份'}
          </p>
          {driveNotice && <p className="hint">{driveNotice}</p>}
          <input
            id="query"
            value={q}
            onChange={(e) => query(e.target.value)}
            placeholder="搜尋標題"
            aria-label="搜尋標題"
          />
          {records.length ? (
            records
          ) : (
            <p className="muted">找不到紀錄</p>
          )}
        </main>
      ) : (
        <main id="home">
          <div className="hero">
            <div id="art" aria-hidden="true" dangerouslySetInnerHTML={banner} />
            <h1>會議紀錄</h1>
            <p className="lead">上傳錄音，產出逐字稿與重點</p>
            <div className="cta">
              {!driveConfigured ? (
                <button type="button" className="large primary" onClick={() => picker.current?.click()}>
                  <FolderOpen /> 從本機裝置選擇錄音
                </button>
              ) : driveConnected ? (
                <button
                  className="large primary"
                  disabled={driveLoading}
                  onClick={() => show('drive')}
                >
                  <FolderOpen />
                  從「{DRIVE_FOLDER_NAME}」選擇錄音
                </button>
              ) : (
                <GoogleSignInButton
                  label={
                    driveLoading
                      ? '連接中…'
                      : `登入 Google · 連接「${DRIVE_FOLDER_NAME}」`
                  }
                  disabled={driveLoading}
                  onClick={() => void handleGoogleLogin(true)}
                />
              )}
            </div>
            <div className="secondaryAction">
              {driveConfigured ? <button
                type="button"
                className="link"
                onClick={() => picker.current?.click()}
              >
                從本機裝置選擇錄音
              </button> : <span className="muted">尚未設定 Google 雲端硬碟</span>}
            </div>
            {driveConnected && (
              <div className="driveStatus">
                <span>{driveUser?.email}</span>
                <span>·</span>
                <button
                  type="button"
                  className="link"
                  disabled={driveSyncing}
                  onClick={() => void syncFromDrive()}
                >
                  {driveSyncing ? '同步中…' : '同步紀錄'}
                </button>
                <span>·</span>
                <button
                  type="button"
                  className="link"
                  onClick={() => void handleGoogleLogout()}
                >
                  登出
                </button>
              </div>
            )}
            {driveNotice && <p className="hint driveNotice">{driveNotice}</p>}
            <div className="formats">M4A、MP3、WAV</div>
            <button className="link key" onClick={() => settings(false)}>
              <KeyRound />
              {key
                ? '已載入金鑰 · 詞庫／Prompt'
                : vault.remembered()
                  ? '解鎖金鑰'
                  : '輸入金鑰'}
            </button>
          </div>
          {!!all.length && (
            <section id="latest">
              <h2>最近紀錄</h2>
              {records}
            </section>
          )}
          <footer>
            <Lock />
            請勿上傳機密資料
          </footer>
        </main>
      )}
      <input
        ref={picker}
        hidden
        type="file"
        aria-label="選擇音檔"
        accept=".m4a,.mp3,.wav,audio/mp4,audio/x-m4a,audio/mpeg,audio/wav"
        onChange={(e) => {
          select(e.target.files?.[0])
          e.target.value = ''
        }}
      />
      {modal === 'settings' ? (
        <Settings
          active={!!key}
          mode={mode}
          focusPrompt={focusPrompt}
          setMode={(next) => {
            setMode(next)
            saveMode(next)
          }}
          change={(k) => {
            setKey(k)
            pause(false)
            say('')
          }}
          close={() => {
            setFocusPrompt(false)
            show('')
          }}
        />
      ) : modal === 'drive' && driveConnected && driveToken && driveFolders ? (
        <DrivePickerModal
          token={driveToken}
          folder={driveFolders.root}
          onPicked={(picked, driveAudioId) => {
            show('')
            select(picked, driveAudioId)
          }}
          onLocalPick={() => picker.current?.click()}
          onAuthExpired={handleDriveExpired}
          close={() => show('')}
        />
      ) : modal === 'help' ? (
        <Modal title="使用說明" close={() => show('')}>
          <p>
            <b>1. 選擇錄音</b>
            <br />
            可從本機選取錄音。以下 Google 登入及雲端功能需先設定 Firebase。
            <br />
            登入 Google 後，系統會自動建立專屬的「{DRIVE_FOLDER_NAME}」資料夾。把 M4A、MP3 或 WAV 丟進去就能直接挑選轉寫，不用在手機本機層層找檔（也保留本機選檔備用）；若放入「{DRIVE_GLOSSARY_FILENAME}」也會自動合併詞庫。
          </p>
          <p>
            <b>2. 選擇模式與轉寫</b>
            <br />
            預設以專寫模型轉逐字稿再由 3.8-Flash 統整；遇額度上限可切換其他模式續傳。可在「設定」調整工程詞庫與統整呈現 Prompt。
          </p>
          <p>
            <b>3. 編輯、匯出與存回「{DRIVE_FOLDER_NAME}」</b>
            <br />
            點擊文字即可修改，在下方勾選逐字稿或會議統整。兩者都選時會分成兩份文字檔，可下載、分享或存回 Google 雲端硬碟「{DRIVE_FOLDER_NAME}」資料夾。
          </p>
          <div className="helpNote">
            <p>
              <b>資料存在哪裡？跨裝置怎麼同步？</b>
              <br />
              • 登入 Google 後，紀錄會自動備份到你雲端硬碟的「{DRIVE_FOLDER_NAME}／系統同步資料（請勿手動刪除）」資料夾，換手機、平板或電腦登入同一個 Google 帳號即可同步；匯出檔則直接存在「{DRIVE_FOLDER_NAME}」資料夾，兩層資料夾內都會自動附上用途說明檔。
              <br />
              • 未登入時，資料只存在目前裝置的瀏覽器（IndexedDB／localStorage），聽記伺服器不會保存任何檔案。清除瀏覽器資料或換裝置會看不到，建議定期匯出備份。
            </p>
            <p>
              <b>可以放到背景自己跑嗎？</b>
              <br />
              每段轉寫完成後才會送出下一段。設定中的段落間隔從上一段開始上傳起算。切換 App 或鎖屏可能讓瀏覽器暫停，回來後會查詢已送出的工作。失敗時可重試該段，或按「稍後繼續」，從「我的紀錄」接著處理。
            </p>
            <p>
              <b>手機／平板如何存到指定資料夾？</b>
              <br />
              登入 Google 後可直接一鍵存進「{DRIVE_FOLDER_NAME}」資料夾；若用本機下載，網頁版無法自動指定路徑，可點「分享 → 儲存到檔案」手動選擇位置。
            </p>
          </div>
          <div className="row spread">
            <span className="muted">聽記 V02</span>
            {!busy && !job && (
              <button
                className="link"
                onClick={() => {
                  show('')
                  void sample()
                    .then((f) => run(f, 5.515, true))
                    .catch((e) => say(message(e)))
                }}
              >
                <Play />
                體驗範例（不使用額度）
              </button>
            )}
          </div>
        </Modal>
      ) : file ? (
        <Preview
          file={file}
          active={!!key}
          mode={mode}
          setMode={(next) => {
            setMode(next)
            saveMode(next)
          }}
          close={() => {
            preview(undefined)
            setFileDriveId('')
          }}
          settings={() => settings(false)}
          reselect={() => {
            preview(undefined)
            setFileDriveId('')
            if (driveConnected) show('drive')
            else setTimeout(() => picker.current?.click(), 0)
          }}
          start={(d, selectedMode) =>
            run(file, d, false, selectedMode, fileDriveId)
          }
        />
      ) : null}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
