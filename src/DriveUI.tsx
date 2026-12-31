import { useEffect, useState, useCallback } from 'react'
import {
  AudioLines,
  ExternalLink,
  FolderOpen,
  RefreshCw,
} from 'lucide-react'
import { Modal } from './Editor'
import {
  DRIVE_FOLDER_NAME,
  DriveAuthError,
  downloadDriveFile,
  listDriveAudioFiles,
  type DriveAudioItem,
  type DriveFolder,
} from './drive'

export function GoogleSignInButton({
  label = '使用 Google 帳號登入',
  disabled = false,
  onClick,
}: {
  label?: string
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      className="gsi-material-button"
      disabled={disabled}
      onClick={onClick}
    >
      <div className="gsi-material-button-state" />
      <div className="gsi-material-button-content-wrapper">
        <div className="gsi-material-button-icon" aria-hidden="true">
          <svg
            version="1.1"
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 48 48"
            style={{ display: 'block' }}
          >
            <path
              fill="#EA4335"
              d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
            />
            <path
              fill="#4285F4"
              d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
            />
            <path
              fill="#FBBC05"
              d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
            />
            <path
              fill="#34A853"
              d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
            />
            <path fill="none" d="M0 0h48v48H0z" />
          </svg>
        </div>
        <span className="gsi-material-button-contents">{label}</span>
      </div>
    </button>
  )
}

function formatSize(bytes: number): string {
  if (!bytes) return '未知大小'
  if (bytes >= 1e9) return (bytes / 1e9).toFixed(2) + ' GB'
  if (bytes >= 1e6) return (bytes / 1e6).toFixed(1) + ' MB'
  return Math.max(1, Math.round(bytes / 1e3)) + ' KB'
}

export function DrivePickerModal({
  token,
  folder,
  onPicked,
  onLocalPick,
  onAuthExpired,
  close,
}: {
  token: string
  folder: DriveFolder
  onPicked: (file: File, driveAudioId: string) => void
  onLocalPick: () => void
  onAuthExpired: () => void
  close: () => void
}) {
  const [items, setItems] = useState<DriveAudioItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [downloadingId, setDownloadingId] = useState('')
  const [progress, setProgress] = useState(0)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const list = await listDriveAudioFiles(token, folder.id)
      setItems(list)
    } catch (e) {
      if (e instanceof DriveAuthError) {
        onAuthExpired()
        return
      }
      setError(e instanceof Error ? e.message : '無法讀取「聽記」資料夾。')
    } finally {
      setLoading(false)
    }
  }, [token, folder.id, onAuthExpired])

  useEffect(() => {
    void load()
  }, [load])

  async function choose(item: DriveAudioItem) {
    setDownloadingId(item.id)
    setProgress(0)
    setError('')
    try {
      const file = await downloadDriveFile(token, item, (p) =>
        setProgress(Math.round(p * 100)),
      )
      onPicked(file, item.id)
    } catch (e) {
      if (e instanceof DriveAuthError) {
        onAuthExpired()
        return
      }
      setError(e instanceof Error ? e.message : '下載錄音失敗，請重試。')
      setDownloadingId('')
    }
  }

  return (
    <Modal title={`從「${DRIVE_FOLDER_NAME}」資料夾選擇錄音`} close={close}>
      <div className="row spread driveBar">
        <span className="muted">
          將 M4A／MP3／WAV 放進雲端硬碟「{DRIVE_FOLDER_NAME}」資料夾
        </span>
        <button
          type="button"
          className="link"
          disabled={loading || !!downloadingId}
          onClick={() => void load()}
        >
          <RefreshCw />
          重新整理
        </button>
      </div>
      {folder.webViewLink && (
        <a
          className="driveFolderLink"
          href={folder.webViewLink}
          target="_blank"
          rel="noopener noreferrer"
        >
          <ExternalLink />
          開啟 Google 雲端硬碟「{DRIVE_FOLDER_NAME}」資料夾
        </a>
      )}
      {error && <div className="warn">{error}</div>}
      {loading ? (
        <div className="driveSkeleton" aria-live="polite">
          正在讀取「{DRIVE_FOLDER_NAME}」資料夾…
        </div>
      ) : items.length === 0 ? (
        <div className="driveEmpty">
          <p>
            目前「{DRIVE_FOLDER_NAME}」資料夾裡沒有支援的錄音檔。
            <br />
            <span className="muted">
              請先用手機或電腦把 M4A、MP3 或 WAV 上傳到此資料夾，再按上方「重新整理」。
            </span>
          </p>
        </div>
      ) : (
        <div className="driveList">
          {items.map((item) => {
            const busyThis = downloadingId === item.id
            return (
              <button
                key={item.id}
                type="button"
                className="driveItem"
                disabled={!!downloadingId}
                onClick={() => void choose(item)}
              >
                <span className="tile">
                  <AudioLines />
                </span>
                <span className="driveItemText">
                  <b>{item.name}</b>
                  <small>
                    {busyThis
                      ? `下載中 ${progress}%…`
                      : `${formatSize(item.size)}${item.modifiedTime ? ' · ' + new Date(item.modifiedTime).toLocaleDateString('zh-TW') : ''}`}
                  </small>
                </span>
              </button>
            )
          })}
        </div>
      )}
      <div className="driveFooter">
        <button
          type="button"
          className="link"
          disabled={!!downloadingId}
          onClick={() => {
            close()
            onLocalPick()
          }}
        >
          <FolderOpen />
          改從本機裝置選擇錄音
        </button>
      </div>
    </Modal>
  )
}
