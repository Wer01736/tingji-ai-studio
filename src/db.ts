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
export async function readAudio(id: string) {
  return (await db()).get('audio', id)
}
export async function save(m: Memo, audio?: Blob | null): Promise<Memo> {
  const tx = (await db()).transaction(['memos', 'audio'], 'readwrite')
  const meta = tx.objectStore('memos')
  const old = await meta.get(m.id)
  if ((old?.revision ?? 0) !== m.revision)
    throw Error('另一分頁已更新或移除紀錄。請先匯出，再重新開啟。')
  const next = { ...m, revision: m.revision + 1, updated: Date.now() }
  const requests: Promise<unknown>[] = [meta.put(next), tx.done]
  if (audio) requests.push(tx.objectStore('audio').put(audio, m.id))
  if (audio === null) requests.push(tx.objectStore('audio').delete(m.id))
  await Promise.all(requests)
  return next
}
export async function remove(id: string) {
  const tx = (await db()).transaction(['memos', 'audio'], 'readwrite')
  await Promise.all([
    tx.objectStore('memos').delete(id),
    tx.objectStore('audio').delete(id),
    tx.done,
  ])
}
