import { acceptRemote, acknowledgeSync, claimSyncOwner, getMemo, list } from './db'
import {
  DriveSyncConflict, listDriveSyncedMemos, readDriveMemo, syncMemoToDrive,
} from './drive'
import type { Memo } from './model'
import { decideSync, lineage } from './syncVersion'

export type SyncSession = { token: string; folderId: string; owner: string }
type Outcome = { action: 'push' | 'pull' | 'link' | 'skip' | 'deferred'; syncId?: string }
export type SyncReport = { pulled: number; pushed: number; conflicts: number; deferred: number; conflictIds: string[]; deferredIds: string[] }

// Callers serialize all work in this session (including edits and retries).
// Read the *latest durable* local row rather than publishing an old in-memory
// callback snapshot. Never pull into a currently edited/processing record.
async function reconcile(
  session: SyncSession, id: string, remote: Memo | undefined,
  canPull: (id: string) => boolean,
): Promise<Outcome> {
  const local = await getMemo(id)
  const decision = await decideSync(local, remote, session.owner)
  if (decision.action === 'skip') return { action: 'skip' }
  if (decision.action === 'conflict') throw new DriveSyncConflict()
  if (decision.action === 'pull') {
    if (!canPull(id)) return { action: 'deferred' }
    await acceptRemote(remote!, session.owner, decision.remoteVersion!, local?.revision ?? 0)
    return { action: 'pull', syncId: remote!.driveSyncId }
  }
  if (decision.action === 'link') {
    await acknowledgeSync(id, session.owner, remote!.driveSyncId!, decision.remoteVersion!, lineage(remote!))
    return { action: 'link', syncId: remote!.driveSyncId }
  }
  // Protect account ownership before a write, even if the browser is shared.
  const current = await getMemo(id)
  if (!current || current.revision !== local!.revision ||
      (current.syncOwner && current.syncOwner !== session.owner)) {
    throw Error('本機紀錄剛更新，稍後再次同步。')
  }
  await claimSyncOwner(id, session.owner, decision.localVersion!)
  const syncId = await syncMemoToDrive(session.token, session.folderId, local!, remote)
  const history = remote
    ? Array.from(new Set([decision.remoteVersion!, ...lineage(remote)])).slice(0, 64)
    : []
  await acknowledgeSync(id, session.owner, syncId, decision.localVersion!, history)
  return { action: 'push', syncId }
}

export async function syncRecord(session: SyncSession, id: string, canPull: (id: string) => boolean) {
  const local = await getMemo(id)
  if (!local || local.demo || (local.syncOwner && local.syncOwner !== session.owner))
    return { action: 'skip' } as Outcome
  const remote = await readDriveMemo(session.token, session.folderId, id)
  return reconcile(session, id, remote?.memo, canPull)
}

export async function syncRecords(
  session: SyncSession, canPull: (id: string) => boolean,
  isCurrent: () => boolean = () => true,
): Promise<SyncReport> {
  const remote = await listDriveSyncedMemos(session.token, session.folderId)
  const byId = new Map(remote.map((m) => [m.id, m]))
  const local = await list()
  const ids = new Set([...byId.keys(), ...local.map((m) => m.id)])
  const report: SyncReport = { pulled: 0, pushed: 0, conflicts: 0, deferred: 0, conflictIds: [], deferredIds: [] }
  for (const id of ids) {
    if (!isCurrent()) break
    try {
      const result = await reconcile(session, id, byId.get(id), canPull)
      if (result.action === 'pull') report.pulled++
      if (result.action === 'push') report.pushed++
      if (result.action === 'deferred') { report.deferred++; report.deferredIds.push(id) }
    } catch (e) {
      if (e instanceof DriveSyncConflict) { report.conflicts++; report.conflictIds.push(id) }
      else throw e
    }
  }
  return report
}
