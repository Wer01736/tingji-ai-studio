import type { Memo } from './model'
import { cloudMemo, lineage, versionOf } from './syncVersion'

export const DRIVE_FOLDER_NAME = '聽記'
export const DRIVE_SYNC_FOLDER_NAME = '系統同步資料（請勿手動刪除）'
export const DRIVE_GLOSSARY_FILENAME = '常用詞庫.txt'
const LEGACY_SYNC_FOLDER_NAME = '紀錄備份'
const ROOT_README_NAME = '00_聽記資料夾說明（可放心保留）.txt'
const SYNC_README_NAME = '00_此資料夾用途說明（請勿手動刪除）.txt'
const DRIVE_API = 'https://www.googleapis.com/drive/v3'
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3'
const AUDIO_EXT_RE = /\.(m4a|mp3|wav)$/i
const SYNC_SUFFIX = '.tingji.json'

export type DriveFolder = {
  id: string
  name: string
  webViewLink?: string
}

export type DriveFolders = {
  root: DriveFolder
  sync: DriveFolder
}

export type DriveAudioItem = {
  id: string
  name: string
  mimeType: string
  size: number
  modifiedTime: string
  webViewLink?: string
}

export class DriveAuthError extends Error {
  constructor(message = 'Google 雲端硬碟登入已過期，請重新登入。') {
    super(message)
    this.name = 'DriveAuthError'
  }
}

function normalizeAudioMime(name: string, mimeType: string): string {
  const lower = name.toLowerCase()
  if (lower.endsWith('.m4a')) return 'audio/mp4'
  if (lower.endsWith('.mp3')) return 'audio/mpeg'
  if (lower.endsWith('.wav')) return 'audio/wav'
  return mimeType || 'audio/mp4'
}

export function isSupportedDriveAudio(file: {
  name?: string
  mimeType?: string
}): boolean {
  const name = file.name || ''
  const mime = (file.mimeType || '').toLowerCase()
  if (AUDIO_EXT_RE.test(name)) return true
  return (
    mime === 'audio/mp4' ||
    mime === 'audio/x-m4a' ||
    mime === 'audio/m4a' ||
    mime === 'audio/mpeg' ||
    mime === 'audio/mp3' ||
    mime === 'audio/wav' ||
    mime === 'audio/x-wav'
  )
}

async function driveFetch(
  url: string,
  token: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers)
  headers.set('Authorization', 'Bearer ' + token)
  const r = await fetch(url, { ...init, headers })
  if (r.status === 401) throw new DriveAuthError()
  if (r.status === 412) throw new DriveSyncConflict()
  if (!r.ok) {
    let detail = ''
    try {
      const data = await r.json()
      detail = data?.error?.message || ''
    } catch {
      /* ignore parse failure */
    }
    throw Error(
      detail
        ? `Google 雲端硬碟操作失敗（${r.status}）：${detail}`
        : `Google 雲端硬碟操作失敗（${r.status}）。`,
    )
  }
  return r
}

function escapeDriveQuery(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
}

async function findFolder(
  token: string,
  name: string,
  parentId: string,
): Promise<DriveFolder | null> {
  const q = [
    `mimeType = 'application/vnd.google-apps.folder'`,
    `name = '${escapeDriveQuery(name)}'`,
    `'${escapeDriveQuery(parentId)}' in parents`,
    `trashed = false`,
  ].join(' and ')
  const params = new URLSearchParams({
    q,
    fields: 'files(id,name,webViewLink)',
    orderBy: 'createdTime asc',
    pageSize: '5',
  })
  const r = await driveFetch(`${DRIVE_API}/files?${params}`, token)
  const data = await r.json()
  const first = data?.files?.[0]
  return first?.id
    ? { id: first.id, name: first.name, webViewLink: first.webViewLink }
    : null
}

async function createFolder(
  token: string,
  name: string,
  parentId: string,
  description = '',
): Promise<DriveFolder> {
  const params = new URLSearchParams({ fields: 'id,name,webViewLink' })
  const r = await driveFetch(`${DRIVE_API}/files?${params}`, token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name,
      mimeType: 'application/vnd.google-apps.folder',
      parents: [parentId],
      ...(description ? { description } : {}),
    }),
  })
  const data = await r.json()
  if (!data?.id) throw Error(`無法建立「${name}」資料夾。`)
  return { id: data.id, name: data.name, webViewLink: data.webViewLink }
}

const ROOT_README_TEXT = `【聽記 — Google 雲端硬碟資料夾說明】

1. 這個資料夾是做什麼的？
• 這裡是「聽記」網頁版的專用工作資料夾。
• 你可以把要轉寫的錄音檔（M4A、MP3、WAV）直接放進這裡，再到網頁中挑選轉寫。
• 當你在網頁中點選「存到 Google 雲端硬碟『聽記』」時，產出的文字檔（例如「檔名-匯總.txt」、「檔名-逐字稿.txt」）或含原音的 ZIP 也會存在這裡。
• 若在這裡放一份名為「${DRIVE_GLOSSARY_FILENAME}」的純文字檔（每行一個工程／公司專有名詞），網頁在轉寫與統整時會自動讀取套用。

2. 手動修改或刪除這裡的檔案會怎樣？
• 刪除這裡的「錄音檔」：已轉寫好的逐字稿和統整不會不見，但如果換另一台裝置想重新回聽原音，或要續傳還沒跑完的段落，會因為找不到原音而無法讀取。
• 刪除或改名這裡的「.txt / .zip 匯出檔」：只會影響這份匯出檔本身，不會刪除網頁內「我的紀錄」裡的資料。

3. 底下的子資料夾「${DRIVE_SYNC_FOLDER_NAME}」是什麼？
• 裡面放的是「聽記」用來跨裝置同步「我的紀錄」的備份資料（.tingji.json），讓你在另一台電腦、手機或平板登入同一個 Google 帳號時，能自動載入所有逐字稿、統整與進度。
• 請不要手動修改或刪除該子資料夾裡的檔案，以免造成跨裝置同步紀錄遺失。若要刪除單筆紀錄，請直接在「聽記」網頁裡刪除。
`

const SYNC_README_TEXT = `【${DRIVE_SYNC_FOLDER_NAME} — 用途說明】

1. 這個資料夾是做什麼的？
• 這裡存放「聽記」自動產生的跨裝置同步檔（副檔名為 .tingji.json），包含你在網頁「我的紀錄」中的所有逐字稿文字、會議統整、標題與分段進度。

2. 刪除或修改裡面的檔案會怎樣？
• 如果手動刪除這裡的 .tingji.json 檔案：該筆紀錄的「雲端跨裝置備份」會消失，換別台電腦或手機登入時會看不到那筆紀錄（原本存在同一台裝置瀏覽器內的暫存則不受影響）。
• 如果手動刪除這裡的檔案：**不會**刪掉上一層「聽記」資料夾裡的原始錄音檔，也**不會**刪掉你手動匯出的 .txt 文字檔。

3. 正確清理方式
• 如需刪除不需要的紀錄，請回到「聽記」網頁版打開該筆紀錄刪除，系統會自動幫你同步清理這份備份檔。
`

async function ensureTextFileIfMissing(
  token: string,
  folderId: string,
  name: string,
  content: string,
): Promise<void> {
  const q = [
    `'${escapeDriveQuery(folderId)}' in parents`,
    `name = '${escapeDriveQuery(name)}'`,
    `trashed = false`,
  ].join(' and ')
  const params = new URLSearchParams({ q, fields: 'files(id)', pageSize: '1' })
  const res = await driveFetch(`${DRIVE_API}/files?${params}`, token)
  const data = await res.json()
  if (data?.files?.length) return
  const blob = new Blob(['\uFEFF' + content], { type: 'text/plain; charset=utf-8' })
  const { body, boundary } = buildMultipartBody(
    { name, parents: [folderId], mimeType: 'text/plain' },
    blob,
  )
  const upParams = new URLSearchParams({ uploadType: 'multipart', fields: 'id' })
  await driveFetch(`${DRIVE_UPLOAD_API}/files?${upParams}`, token, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  })
}

const folderCache = new Map<string, DriveFolders>()

export function clearDriveFolderCache(): void {
  folderCache.clear()
}

export async function ensureDriveFolders(
  token: string,
  userKey = 'default',
): Promise<DriveFolders> {
  const hit = folderCache.get(userKey)
  if (hit) return hit
  const root =
    (await findFolder(token, DRIVE_FOLDER_NAME, 'root')) ||
    (await createFolder(
      token,
      DRIVE_FOLDER_NAME,
      'root',
      '「聽記」專用資料夾：存放原始錄音檔與匯出的逐字稿／統整文字檔。',
    ))
  const sync =
    (await findFolder(token, DRIVE_SYNC_FOLDER_NAME, root.id)) ||
    (await findFolder(token, LEGACY_SYNC_FOLDER_NAME, root.id)) ||
    (await createFolder(
      token,
      DRIVE_SYNC_FOLDER_NAME,
      root.id,
      '「聽記」跨裝置同步專用（系統自動管理，請勿手動修改或刪除）。',
    ))
  await ensureTextFileIfMissing(token, root.id, ROOT_README_NAME, ROOT_README_TEXT).catch(
    () => {},
  )
  await ensureTextFileIfMissing(token, sync.id, SYNC_README_NAME, SYNC_README_TEXT).catch(
    () => {},
  )
  const out = { root, sync }
  folderCache.set(userKey, out)
  return out
}

export async function listDriveAudioFiles(
  token: string,
  folderId: string,
): Promise<DriveAudioItem[]> {
  const q = [`'${escapeDriveQuery(folderId)}' in parents`, `trashed = false`].join(
    ' and ',
  )
  const params = new URLSearchParams({
    q,
    fields: 'files(id,name,mimeType,size,modifiedTime,webViewLink)',
    orderBy: 'modifiedTime desc',
    pageSize: '100',
  })
  const r = await driveFetch(`${DRIVE_API}/files?${params}`, token)
  const data = await r.json()
  const items: DriveAudioItem[] = []
  for (const f of data?.files || []) {
    if (f.mimeType === 'application/vnd.google-apps.folder') continue
    if (!isSupportedDriveAudio(f)) continue
    items.push({
      id: f.id,
      name: f.name,
      mimeType: f.mimeType || '',
      size: Number(f.size || 0),
      modifiedTime: f.modifiedTime || '',
      webViewLink: f.webViewLink,
    })
  }
  return items
}

export async function readDriveGlossaryFile(
  token: string,
  folderId: string,
  maxLength = 4000,
): Promise<string> {
  const q = [
    `'${escapeDriveQuery(folderId)}' in parents`,
    `name = '${escapeDriveQuery(DRIVE_GLOSSARY_FILENAME)}'`,
    `trashed = false`,
  ].join(' and ')
  const params = new URLSearchParams({
    q,
    fields: 'files(id,name)',
    orderBy: 'modifiedTime desc',
    pageSize: '1',
  })
  const r = await driveFetch(`${DRIVE_API}/files?${params}`, token)
  const data = await r.json()
  const fileId = data?.files?.[0]?.id
  if (!fileId) return ''
  const textRes = await driveFetch(
    `${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`,
    token,
  )
  const raw = (await textRes.text()).replace(/^\uFEFF/, '').trim()
  return raw.slice(0, maxLength)
}

export async function downloadDriveFile(
  token: string,
  item: Pick<DriveAudioItem, 'id' | 'name' | 'mimeType' | 'size'>,
  onProgress?: (ratio: number) => void,
): Promise<File> {
  const r = await driveFetch(
    `${DRIVE_API}/files/${encodeURIComponent(item.id)}?alt=media`,
    token,
  )
  const mime = normalizeAudioMime(item.name, item.mimeType)
  if (!r.body || !item.size) {
    const blob = await r.blob()
    onProgress?.(1)
    return new File([blob], item.name, { type: mime })
  }
  const reader = r.body.getReader()
  const chunks: Uint8Array[] = []
  let received = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      chunks.push(value)
      received += value.byteLength
      onProgress?.(Math.min(0.99, received / item.size))
    }
  }
  onProgress?.(1)
  return new File(chunks as BlobPart[], item.name, { type: mime })
}

function buildMultipartBody(
  metadata: object,
  content: Blob,
): { body: Blob; boundary: string } {
  const boundary = 'tingji-' + crypto.randomUUID().replace(/-/g, '')
  const head =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${content.type || 'application/octet-stream'}\r\n\r\n`
  const tail = `\r\n--${boundary}--`
  return {
    body: new Blob([head, content, tail]),
    boundary,
  }
}

export async function uploadFileToDriveFolder(
  token: string,
  folderId: string,
  file: File,
): Promise<{ id: string; name: string; webViewLink?: string }> {
  const metadata = {
    name: file.name,
    parents: [folderId],
  }
  // Use multipart upload for smaller files (<= 4 MiB); resumable for larger ZIPs/audio.
  if (file.size <= 4 * 1024 * 1024) {
    const { body, boundary } = buildMultipartBody(metadata, file)
    const params = new URLSearchParams({
      uploadType: 'multipart',
      fields: 'id,name,webViewLink',
    })
    const r = await driveFetch(
      `${DRIVE_UPLOAD_API}/files?${params}`,
      token,
      {
        method: 'POST',
        headers: {
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body,
      },
    )
    const data = await r.json()
    if (!data?.id) throw Error('上傳至 Google 雲端硬碟失敗。')
    return { id: data.id, name: data.name, webViewLink: data.webViewLink }
  }

  const initParams = new URLSearchParams({
    uploadType: 'resumable',
    fields: 'id,name,webViewLink',
  })
  const initRes = await driveFetch(
    `${DRIVE_UPLOAD_API}/files?${initParams}`,
    token,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': file.type || 'application/octet-stream',
        'X-Upload-Content-Length': String(file.size),
      },
      body: JSON.stringify(metadata),
    },
  )
  const sessionUrl = initRes.headers.get('Location')
  if (!sessionUrl) throw Error('無法建立 Google 雲端硬碟上傳工作。')
  const putRes = await fetch(sessionUrl, {
    method: 'PUT',
    headers: {
      'Content-Type': file.type || 'application/octet-stream',
    },
    body: file,
  })
  if (putRes.status === 401) throw new DriveAuthError()
  if (!putRes.ok) throw Error(`上傳至 Google 雲端硬碟失敗（${putRes.status}）。`)
  const data = await putRes.json()
  if (!data?.id) throw Error('上傳至 Google 雲端硬碟失敗。')
  return { id: data.id, name: data.name, webViewLink: data.webViewLink }
}

function isSafeMemo(x: unknown): x is Memo {
  if (!x || typeof x !== 'object') return false
  const m = x as Partial<Memo>
  return (
    typeof m.id === 'string' &&
    m.id.length > 0 &&
    typeof m.name === 'string' &&
    typeof m.filename === 'string' &&
    Number.isFinite(m.duration) && Number.isFinite(m.created) &&
    Array.isArray(m.parts) && m.parts.every((p) => !!p && typeof p.words === 'string') &&
    typeof m.notes === 'string' && typeof m.warning === 'string' &&
    typeof m.done === 'boolean' &&
    (m.phase === 'ready' || m.phase === 'running' || m.phase === 'failed') &&
    typeof m.updated === 'number'
  )
}

export class DriveSyncConflict extends Error {
  constructor(message = '雲端紀錄已由其他裝置變更，已保留本機內容。') {
    super(message)
    this.name = 'DriveSyncConflict'
  }
}

type SyncFile = { id: string; name: string }
async function listSyncFiles(token: string, folderId: string, id?: string): Promise<SyncFile[]> {
  const q = [
    `'${escapeDriveQuery(folderId)}' in parents`,
    'trashed = false',
    id ? `name = '${escapeDriveQuery(id + SYNC_SUFFIX)}'` : `name contains '${SYNC_SUFFIX}'`,
  ].join(' and ')
  const params = new URLSearchParams({
    q, fields: 'nextPageToken,files(id,name)', pageSize: '100',
  })
  const files: SyncFile[] = []
  do {
    const res = await driveFetch(`${DRIVE_API}/files?${params}`, token)
    const data = await res.json()
    files.push(...(data.files || []).filter((f: SyncFile) => f.name.endsWith(SYNC_SUFFIX)))
    if (!data.nextPageToken) break
    params.set('pageToken', data.nextPageToken)
  } while (true)
  return files
}

async function readSyncFile(token: string, file: SyncFile): Promise<{ memo: Memo; etag?: string }> {
  const res = await driveFetch(
    `${DRIVE_API}/files/${encodeURIComponent(file.id)}?alt=media`, token,
  )
  const raw = await res.json()
  if (!isSafeMemo(raw) || file.name !== raw.id + SYNC_SUFFIX)
    throw new DriveSyncConflict('同步檔格式或紀錄 ID 不符，已停止覆寫。')
  // Never trust device-local bookkeeping from a remote document.
  const { syncOwner: _owner, syncBase: _base, syncPending: _pending, ...memo } = raw
  return { memo: { ...memo, driveSyncId: file.id }, etag: res.headers.get('ETag') || undefined }
}

export async function readDriveMemo(token: string, folderId: string, id: string) {
  const files = await listSyncFiles(token, folderId, id)
  if (files.length > 1) throw new DriveSyncConflict('發現重複的同步檔，已停止覆寫。')
  return files.length ? readSyncFile(token, files[0]) : undefined
}

export async function listDriveSyncedMemos(token: string, folderId: string): Promise<Memo[]> {
  const files = await listSyncFiles(token, folderId)
  const memos: Memo[] = []
  const ids = new Set<string>()
  for (const f of files) {
    const { memo } = await readSyncFile(token, f)
    if (ids.has(memo.id)) throw new DriveSyncConflict('發現重複的同步檔，已停止覆寫。')
    ids.add(memo.id)
    memos.push(memo)
  }
  return memos
}

/** Update by record ID, and verify the remote base before writing. */
export async function syncMemoToDrive(
  token: string,
  syncFolderId: string,
  memo: Memo,
  expected?: Memo,
): Promise<string> {
  const filename = `${memo.id}${SYNC_SUFFIX}`
  const current = await readDriveMemo(token, syncFolderId, memo.id)
  if (!!current !== !!expected ||
      (current && expected && (current.memo.driveSyncId !== expected.driveSyncId ||
        await versionOf(current.memo) !== await versionOf(expected))))
    throw new DriveSyncConflict()
  const fileId = current?.memo.driveSyncId
  const history = current
    ? Array.from(new Set([await versionOf(current.memo), ...lineage(current.memo)])).slice(0, 64)
    : []
  const shared = cloudMemo({ ...memo, driveSyncId: fileId }, history)
  const blob = new Blob([JSON.stringify(shared)], { type: 'application/json' })
  let writtenId: string
  if (fileId) {
    const params = new URLSearchParams({ uploadType: 'media', fields: 'id' })
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    // Use the provider's conditional write token if exposed by the API/CORS.
    if (current?.etag) headers['If-Match'] = current.etag
    const r = await driveFetch(
      `${DRIVE_UPLOAD_API}/files/${encodeURIComponent(fileId)}?${params}`, token,
      { method: 'PATCH', headers, body: blob },
    )
    const data = await r.json()
    writtenId = data?.id || fileId
    if (writtenId !== fileId) throw new DriveSyncConflict('同步檔 ID 發生異常。')
  } else {
    const { body, boundary } = buildMultipartBody(
      { name: filename, parents: [syncFolderId], mimeType: 'application/json' }, blob,
    )
    const params = new URLSearchParams({ uploadType: 'multipart', fields: 'id' })
    const r = await driveFetch(`${DRIVE_UPLOAD_API}/files?${params}`, token, {
      method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body,
    })
    writtenId = (await r.json())?.id
    if (!writtenId) throw Error('同步紀錄至 Google 雲端硬碟失敗。')
  }
  // Never acknowledge a write until the remote file can be read back.
  const verified = await readSyncFile(token, { id: writtenId, name: filename })
  if (await versionOf(verified.memo) !== await versionOf(memo)) throw new DriveSyncConflict()
  return writtenId
}

export async function deleteDriveFile(
  token: string,
  fileId: string,
): Promise<void> {
  await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}`, token, {
    method: 'DELETE',
  })
}
