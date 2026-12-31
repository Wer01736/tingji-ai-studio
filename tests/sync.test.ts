import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { build } from '../src/exports.ts'
import { nextUnfinished, retryFailed, sliceSummary } from '../src/gemini.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { newMemo, type Memo } from '../src/model.ts'
import { acceptRemote, acknowledgeSync, cacheAudio, getMemo, list, readAudio, remove, save } from '../src/db.ts'
import { decideSync, lineage, versionOf } from '../src/syncVersion.ts'
import { DriveSyncConflict, readDriveMemo, syncMemoToDrive } from '../src/drive.ts'
import { syncRecord, syncRecords } from '../src/sync.ts'

const audio = new File(['synthetic'], 'sync.m4a', { type: 'audio/m4a' })
const newRunning = (): Memo => ({
  ...newMemo(audio, 2858.752), mode: 'transcribe', driveAudioId: 'test-audio',
  slices: [0, 714, 1429, 2144].map((start, i) =>
    ({ start, end: [714, 1429, 2144, 2858.752][i], offset: start,
      task: 'job-' + i, taskMode: 'transcribe' })),
})
const complete = (m: Memo, words = '完整逐字稿'): Memo => ({
  ...m, phase: 'ready', done: true, slices: undefined,
  parts: [{ words }], notes: '會議統整', warning: '',
})
const account = { owner: 'personal', token: 'test-token', folderId: 'folder' }
const allowPull = () => true

// Stateful mock for real Drive request paths (including ETag and readback).
function mockDrive() {
  const original = globalThis.fetch
  const files = new Map<string, { id: string; name: string; memo: Memo; version: number }>()
  let writes = 0, postCount = 0, failWrite = false, failReadback = false, readbackArmed = false
  globalThis.fetch = async (input, init) => {
    const u = new URL(String(input))
    const method = init?.method || 'GET'
    assert.equal(u.hostname, 'www.googleapis.com')
    if (method === 'GET' && u.pathname === '/drive/v3/files') {
      const q = u.searchParams.get('q') || ''
      const all = [...files.values()].filter((f) => !q.includes('name = ') || q.includes("name = '" + f.name + "'"))
      return Response.json({ files: all.map(({ id, name }) => ({ id, name })) })
    }
    if (method === 'GET' && u.pathname.startsWith('/drive/v3/files/')) {
      if (readbackArmed) { readbackArmed = false; throw TypeError('失去回應') }
      const f = files.get(u.pathname.split('/').at(-1)!)
      return f ? Response.json(f.memo, { headers: { ETag: '"' + f.version + '"' } }) : new Response(null, { status: 404 })
    }
    if (method === 'POST' || method === 'PATCH') {
      if (failWrite) throw TypeError('離線')
      writes++
      if (method === 'POST') {
        postCount++
        const parts = (await (init!.body as Blob).text()).split('\r\n\r\n')
        const { name } = JSON.parse(parts[1].split('\r\n')[0])
        const memo = JSON.parse(parts[2].split('\r\n')[0])
        const id = 'record-' + postCount
        files.set(id, { id, name, memo, version: 1 })
        if (failReadback) { readbackArmed = true; failReadback = false }
        return Response.json({ id })
      }
      const id = u.pathname.split('/').at(-1)!
      const f = files.get(id)!
      const match = new Headers(init?.headers).get('If-Match')
      if (match !== '"' + f.version + '"') return new Response(null, { status: 412 })
      f.memo = JSON.parse(await (init!.body as Blob).text())
      f.version++
      if (failReadback) { readbackArmed = true; failReadback = false }
      return Response.json({ id })
    }
    throw Error('unexpected ' + method + ' ' + u)
  }
  return {
    files, get writes() { return writes }, get creates() { return postCount },
    set failWrite(v: boolean) { failWrite = v },
    set failReadback(v: boolean) { failReadback = v },
    close() { globalThis.fetch = original },
  }
}
async function clearLocal() {
  for (const m of await list()) await remove(m.id)
}

test('四段送件、雲端回執不增加本機 revision；完成後同一 ID 回寫並由另一裝置恢復', async () => {
  await clearLocal()
  const d = mockDrive()
  try {
    const running = newRunning()
    // Reproduce the original flow: the caller keeps the saved revision
    // while Drive acknowledgement runs independently.
    let row = await save({ ...running, slices: running.slices!.map((s, i) => i ? { ...s, task: undefined } : s) }, audio)
    await syncRecord(account, row.id, allowPull)
    const first = (await getMemo(row.id))!
    assert.equal(first.revision, row.revision)
    assert.equal(first.updated, row.updated)
    const driveId = first.driveSyncId
    for (let count = 2; count <= 4; count++) {
      row = await save({ ...row, slices: running.slices!.map((s, i) => i < count ? s : { ...s, task: undefined }) })
      await syncRecord(account, row.id, allowPull)
    }
    const ready = await save(complete(row))
    await syncRecord(account, ready.id, allowPull)
    const cloud = (await readDriveMemo(account.token, account.folderId, ready.id))!.memo
    assert.equal(cloud.driveSyncId, driveId)
    assert.equal(cloud.phase, 'ready')
    assert.equal(cloud.done, true)
    assert.equal(cloud.parts[0].words, '完整逐字稿')
    assert.equal(cloud.notes, '會議統整')
    assert.equal(cloud.syncOwner, undefined)
    assert.equal(cloud.syncBase, undefined)
    assert.equal(cloud.syncPending, undefined)
    assert.equal(d.creates, 1)
    assert.equal(d.writes, 5)
    await remove(ready.id) // Simulated fresh device: leave cloud intact.
    const report = await syncRecords(account, allowPull)
    assert.equal(report.pulled, 1)
    const pulled = (await getMemo(ready.id))!
    assert.equal(pulled.updated, cloud.updated)
    assert.equal(pulled.done, true)
    assert.deepEqual(pulled.parts, ready.parts)
    assert.equal(pulled.hasAudio, false)
    assert.equal(pulled.driveAudioId, 'test-audio')
    await cacheAudio(pulled.id, audio)
    assert.equal((await getMemo(pulled.id))!.revision, pulled.revision)
    assert.ok(await readAudio(pulled.id))
    await syncRecords(account, allowPull)
    assert.equal(d.writes, 5, 'pulling and caching audio must not re-upload')
  } finally { d.close(); await clearLocal() }
})

test('斷線及已上傳但回應遺失：保留本機，之後補傳最新版本，不建立重複紀錄', async () => {
  await clearLocal()
  const d = mockDrive()
  try {
    let row = await save(newRunning(), audio)
    await syncRecord(account, row.id, allowPull)
    row = await save(complete(row))
    d.failWrite = true
    await assert.rejects(syncRecord(account, row.id, allowPull), /離線/)
    assert.equal((await getMemo(row.id))!.done, true)
    d.failWrite = false
    d.failReadback = true
    await assert.rejects(syncRecord(account, row.id, allowPull), /失去回應/)
    assert.equal((await getMemo(row.id))!.syncPending, await versionOf(row))
    const edited = await save({ ...row, notes: '離線編輯後的統整' })
    await syncRecords(account, allowPull)
    const cloud = (await readDriveMemo(account.token, account.folderId, row.id))!.memo
    assert.equal(cloud.notes, edited.notes)
    assert.equal((await getMemo(row.id))!.syncBase, await versionOf(edited))
    assert.equal(d.creates, 1)
    await syncRecords(account, allowPull)
    assert.equal(d.writes, 3)
  } finally { d.close(); await clearLocal() }
})

test('遠端編輯拉回、不覆蓋開啟中的編輯器；兩邊各自修改與同步帳號隔離', async () => {
  await clearLocal()
  const d = mockDrive()
  try {
    const row = await save(complete(newRunning()), audio)
    await syncRecord(account, row.id, allowPull)
    let remote = (await readDriveMemo(account.token, account.folderId, row.id))!.memo
    await syncMemoToDrive(account.token, account.folderId, { ...remote, notes: '手機編輯' }, remote)
    const deferred = await syncRecords(account, () => false)
    assert.equal(deferred.deferred, 1)
    assert.equal((await getMemo(row.id))!.notes, '會議統整')
    const report = await syncRecords(account, allowPull)
    assert.equal(report.pulled, 1)
    const local = (await getMemo(row.id))!
    assert.equal(local.notes, '手機編輯')
    remote = (await readDriveMemo(account.token, account.folderId, row.id))!.memo
    await syncMemoToDrive(account.token, account.folderId, { ...remote, notes: '手機再次編輯' }, remote)
    await save({ ...local, notes: '電腦另行編輯' })
    const conflict = await syncRecords(account, allowPull)
    assert.equal(conflict.conflicts, 1)
    assert.equal((await getMemo(row.id))!.notes, '電腦另行編輯')
    assert.equal((await readDriveMemo(account.token, account.folderId, row.id))!.memo.notes, '手機再次編輯')
    const writes = d.writes
    await syncRecord({ ...account, owner: 'company' }, row.id, allowPull)
    assert.equal(d.writes, writes)
    // Guard rejects an explicitly stale Drive baseline.
    await assert.rejects(syncMemoToDrive(account.token, account.folderId, local, remote), DriveSyncConflict)
  } finally { d.close(); await clearLocal() }
})

test('舊格式單調進度恢復、較舊 running 不覆蓋完整結果、同時編輯兄弟版本不覆寫', async () => {
  const legacy = newRunning()
  const ready = complete(legacy)
  assert.equal((await decideSync(ready, legacy, account.owner)).action, 'push')
  assert.equal((await decideSync(legacy, ready, account.owner)).action, 'pull')
  assert.equal((await decideSync({ ...legacy, slices: legacy.slices!.map((s, i) => i ? { ...s, task: undefined } : s) }, legacy, account.owner)).action, 'pull')
  const base = await versionOf(ready)
  const a = { ...ready, notes: 'A', syncHistory: [base] }
  const b = { ...ready, notes: 'B', syncHistory: [base] }
  assert.equal((await decideSync({ ...a, syncBase: await versionOf(a) }, b, account.owner)).action, 'conflict')
  assert.equal((await decideSync({ ...ready, syncBase: base }, a, account.owner)).action, 'pull')
  assert.equal((await decideSync({ ...ready, syncOwner: 'company' }, legacy, account.owner)).action, 'skip')
  assert.equal((await decideSync({ ...ready, driveSyncId: 'deleted' }, undefined, account.owner)).action, 'conflict')
  assert.equal(await versionOf({ ...ready, revision: 99, updated: 5, hasAudio: false, driveSyncId: 'a' }), base)
})

test('拉取保留內容時間，舊本機 revision 不能覆蓋已拉取或修改的內容', async () => {
  await clearLocal()
  try {
    const remote = { ...complete(newRunning()), driveSyncId: 'remote-id', updated: 123 }
    const v = await versionOf(remote)
    const row = await acceptRemote(remote, account.owner, v, 0)
    await acknowledgeSync(row.id, account.owner, 'remote-id', v, lineage(remote))
    assert.equal((await getMemo(row.id))!.revision, row.revision)
    const changed = await save({ ...row, notes: '本機編輯' })
    await assert.rejects(acceptRemote(remote, account.owner, v, row.revision), /本機紀錄已變更/)
    await assert.rejects(save(row), /另一分頁已更新/)
    assert.equal((await getMemo(row.id))!.notes, changed.notes)
  } finally { await clearLocal() }
})

test('部分失敗後續傳：已確認的 partial ready 可推進至完整 ready', async () => {
  const partial = {
    ...newRunning(), phase: 'ready' as const, done: false,
    parts: [{ words: '第一段' }], notes: '部分統整', warning: '第二段尚未完成',
  }
  const base = await versionOf(partial)
  const ready = { ...complete(partial), syncBase: base }
  assert.equal((await decideSync(ready, partial, account.owner)).action, 'push')
  const updatedCloud = { ...complete(partial), syncHistory: [base] }
  assert.equal((await decideSync({ ...partial, syncBase: base }, updatedCloud, account.owner)).action, 'pull')
})

test('換裝置後從失敗的第 2 段接續，保留校正和同一筆雲端紀錄，兩份文字分開匯出', async () => {
  await clearLocal()
  const d = mockDrive()
  try {
    const drive = globalThis.fetch
    const clip = new File([new Uint8Array(readFileSync('public/sample.m4a'))], '週會.m4a', { type: 'audio/mp4' })
    let submissions = 0
    globalThis.fetch = async (input, init) => {
      if (input === '/api/begin') return Response.json({ step: 8 * 1024 ** 2, session: 'demo' })
      if (input === '/api/chunk') return Response.json({ file: 'files/demo' })
      if (input === '/api/submit') {
        submissions++
        return Response.json(submissions === 2 ? { state: 'failed', message: '雲端逾時' }
          : { state: 'ready', raw: '[00:00] 內容' + submissions })
      }
      return drive(input, init)
    }
    async function checkpoint(m: Memo) {
      const saved = await save(m, m.revision === 0 ? clip : undefined)
      await syncRecord(account, saved.id, allowPull)
      return saved
    }
    const run = (m: Memo) => retryFailed(m, clip, 'test', '', () => {}, checkpoint, { cooldownMs: 0 })
    const stopped = await run({
      ...newMemo(clip, 5.515), driveAudioId: 'audio-id', mode: 'transcribe',
      slices: [0, 1, 2, 4].map((start, i) => ({ start, offset: start, end: [1, 2, 4, 5.515][i] })),
    })
    assert.equal(submissions, 2)
    stopped.parts[0].words = '已校正的第一段'
    await checkpoint(stopped)
    await remove(stopped.id) // Simulate another device with an empty local cache.
    assert.equal((await syncRecords(account, allowPull)).pulled, 1)
    const pulled = (await getMemo(stopped.id))!
    assert.equal(nextUnfinished(pulled.slices), 1)
    assert.deepEqual(sliceSummary(pulled.slices), { ready: 1, failed: 1, pending: 2, running: 0, total: 4 })
    assert.equal(pulled.slices![1].failure, '雲端逾時')
    assert.equal(pulled.hasAudio, false)
    await cacheAudio(pulled.id, clip)
    const ready = await checkpoint({ ...await run(pulled), notes: '測試統整' })
    assert.equal(submissions, 5)
    assert.equal(d.creates, 1)
    const remote = (await readDriveMemo(account.token, account.folderId, ready.id))!.memo
    assert.equal(remote.slices, undefined)
    assert.deepEqual(remote.parts.map((x) => x.words), ['已校正的第一段', '內容3', '內容4', '內容5'])
    const { files } = build(remote, { words: true, notes: true })
    assert.deepEqual(files.map(f => f.name), ['週會-逐字稿.txt', '週會-會議統整.txt'])
    assert.doesNotMatch(await files[0].text(), /測試統整/)
    assert.equal((await files[1].text()).trim(), '測試統整')
  } finally {
    d.close()
  }
})
