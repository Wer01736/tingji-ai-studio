import { openDB, type DBSchema } from 'idb'
import type { Memo } from './model'
interface Store extends DBSchema {
  memos: { key: string; value: Memo }
  audio: { key: string; value: Blob }
}
const connect = () =>
  openDB<Store>('tingji-studio', 1, {
    upgrade(d) {
      if (!d.objectStoreNames.contains('memos'))
        d.createObjectStore('memos', { keyPath: 'id' })
      if (!d.objectStoreNames.contains('audio')) d.createObjectStore('audio')
    },
  })
let instance: ReturnType<typeof connect> | undefined
const db = () => (instance ??= connect())
export async function list() {
  return (await (await db()).getAll('memos')).sort(
    (a, b) => b.created - a.created,
  )
}
export async function getMemo(id: string) {
  return (await db()).get('memos', id)
}
export async function readAudio(id: string) {
  return (await db()).get('audio', id)
}
export async function save(m: Memo, audio?: Blob | null): Promise<Memo> {
  const tx = (await db()).transaction(['memos', 'audio'], 'readwrite')
  const meta = tx.objectStore('memos')
  const old = await meta.get(m.id)
  if ((old?.revision ?? 0) !== m.revision)
    throw Error('另一分頁已更新或移除紀錄。請先匯出，再重新開啟。')
  // A Drive acknowledgement may arrive while transcription holds an older
  // snapshot. Keep bookkeeping from IndexedDB, but never bump the content
  // revision just for the acknowledgement.
  const next: Memo = {
    ...m,
    driveSyncId: old?.driveSyncId ?? m.driveSyncId,
    syncOwner: old?.syncOwner ?? m.syncOwner,
    syncBase: old?.syncBase,
    syncPending: old?.syncPending,
    syncHistory: old?.syncHistory,
    hasAudio: audio === null ? false : audio ? true : old?.hasAudio ?? m.hasAudio,
    revision: m.revision + 1,
    updated: Date.now(),
  }
  const requests: Promise<unknown>[] = [meta.put(next), tx.done]
  if (audio) requests.push(tx.objectStore('audio').put(audio, m.id))
  if (audio === null) requests.push(tx.objectStore('audio').delete(m.id))
  await Promise.all(requests)
  return next
}
// Associate a record before its first upload, even if the request is
// interrupted after Drive accepted it.
export async function claimSyncOwner(id: string, owner: string, version: string) {
  const tx = (await db()).transaction('memos', 'readwrite')
  const old = await tx.store.get(id)
  if (!old || (old.syncOwner && old.syncOwner !== owner)) {
    await tx.done
    throw Error('紀錄屬於另一個 Google 帳號。')
  }
  await tx.store.put({ ...old, syncOwner: owner, syncPending: version })
  await tx.done
}
// Store an acknowledgement independently of content saves. If a newer edit
// arrived during upload, base still describes the version actually uploaded.
export async function acknowledgeSync(
  id: string, owner: string, driveSyncId: string, version: string, history: string[],
) {
  const tx = (await db()).transaction('memos', 'readwrite')
  const old = await tx.store.get(id)
  if (!old || (old.syncOwner && old.syncOwner !== owner)) {
    await tx.done
    return undefined
  }
  const next = { ...old, driveSyncId, syncOwner: owner, syncBase: version,
    syncPending: old.syncPending === version ? undefined : old.syncPending, syncHistory: history }
  await tx.store.put(next)
  await tx.done
  return next
}

// Pulls do not create new cloud content versions or rewrite updated timestamps.
// The revision check prevents a concurrent local edit from being overwritten.
export async function acceptRemote(
  remote: Memo, owner: string, version: string, expectedRevision: number,
) {
  const tx = (await db()).transaction(['memos', 'audio'], 'readwrite')
  const meta = tx.objectStore('memos')
  const old = await meta.get(remote.id)
  if ((old?.revision ?? 0) !== expectedRevision ||
      (old?.syncOwner && old.syncOwner !== owner)) {
    await tx.done
    throw Error('本機紀錄已變更，請再次同步。')
  }
  const next: Memo = {
    ...remote,
    revision: expectedRevision + 1,
    syncOwner: owner,
    syncBase: version,
    syncPending: undefined,
    hasAudio: !!(await tx.objectStore('audio').getKey(remote.id)),
  }
  await meta.put(next)
  await tx.done
  return next
}

// Caching the audio on this device does not change the transcript version.
export async function cacheAudio(id: string, audio: Blob) {
  const tx = (await db()).transaction(['memos', 'audio'], 'readwrite')
  const old = await tx.objectStore('memos').get(id)
  if (old) {
    await tx.objectStore('audio').put(audio, id)
    await tx.objectStore('memos').put({ ...old, hasAudio: true })
  }
  await tx.done
}

export async function remove(id: string) {
  const tx = (await db()).transaction(['memos', 'audio'], 'readwrite')
  await Promise.all([
    tx.objectStore('memos').delete(id),
    tx.objectStore('audio').delete(id),
    tx.done,
  ])
}
