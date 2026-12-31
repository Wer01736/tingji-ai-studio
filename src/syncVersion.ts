import type { Memo } from './model'

// Stable semantic version: device-local revision, clock, cached audio and
// sync metadata are not part of the shared transcription content.
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    return Object.fromEntries(Object.keys(obj).sort()
      .filter((k) => obj[k] !== undefined)
      .map((k) => [k, canonical(obj[k])]))
  }
  return value
}
export function contentOf(m: Memo) {
  return JSON.stringify(canonical({
    id: m.id, name: m.name, filename: m.filename, duration: m.duration,
    created: m.created, mime: m.mime, mode: m.mode, driveAudioId: m.driveAudioId,
    phase: m.phase, done: m.done, stale: m.stale, warning: m.warning,
    notes: m.notes, parts: m.parts, task: m.task, slices: m.slices,
  }))
}
export async function versionOf(m: Memo) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(contentOf(m)))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}
export function cloudMemo(m: Memo, history: string[]): Memo {
  const { syncOwner: _owner, syncBase: _base, syncPending: _pending, ...shared } = m
  return { ...shared, hasAudio: !!m.driveAudioId, syncHistory: history }
}
export function lineage(m: Memo): string[] {
  return Array.isArray(m.syncHistory)
    ? m.syncHistory.filter((v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)).slice(0, 64)
    : []
}

export type SyncDecision = 'push' | 'pull' | 'link' | 'conflict' | 'skip'
export type Decision = { action: SyncDecision; localVersion?: string; remoteVersion?: string }

// Legacy records used wall-clock timestamps and sometimes didn't advance
// local revisions. Only recover clearly monotonic processing progress;
// ambiguous edits require review rather than overwriting either copy.
function sameRecording(a: Memo, b: Memo) {
  return a.id === b.id && a.filename === b.filename && a.duration === b.duration &&
    a.created === b.created &&
    (!a.driveAudioId || !b.driveAudioId || a.driveAudioId === b.driveAudioId)
}
function complete(m: Memo) {
  return m.phase === 'ready' && m.done && m.parts.some((p) => p.words.trim())
}
function advancesRunning(older: Memo, newer: Memo) {
  if (older.phase !== 'running' || older.notes.trim() || !sameRecording(older, newer)) return false
  if (complete(newer)) return true
  if (newer.phase !== 'running' || !older.slices?.length ||
      older.slices.length !== newer.slices?.length ||
      older.parts.length || newer.parts.length || newer.notes.trim()) return false
  let advanced = false
  for (let i = 0; i < older.slices.length; i++) {
    const a = older.slices[i], b = newer.slices[i]
    if (a.start !== b.start || a.end !== b.end) return false
    if (!a.task && !a.result && !a.failure) {
      if (b.task || b.result || b.failure) advanced = true
      continue
    }
    if (JSON.stringify(canonical(a)) !== JSON.stringify(canonical(b))) return false
  }
  return advanced
}
export async function decideSync(local: Memo | undefined, remote: Memo | undefined, owner: string): Promise<Decision> {
  if (local?.demo || remote?.demo || (local?.syncOwner && local.syncOwner !== owner)) return { action: 'skip' }
  const lv = local && await versionOf(local)
  const rv = remote && await versionOf(remote)
  const result = (action: SyncDecision): Decision => ({ action, localVersion: lv, remoteVersion: rv })
  if (!local) return result(remote ? 'pull' : 'skip')
  // A previously linked but now absent file may have been deleted or belongs
  // to another account. Never silently recreate it.
  if (!remote) return result(local.syncBase || local.driveSyncId ? 'conflict' : 'push')
  if (!sameRecording(local, remote)) return result('conflict')
  if (lv === rv) return result('link')
  // A previous upload may have succeeded before the response/readback
  // was lost. Its pending fingerprint is proof of the exact shared base.
  const base = local.syncPending === rv ? rv : local.syncBase
  // Do not regress completed transcripts to running/partial snapshots.
  if (complete(remote) && !complete(local)) {
    if (advancesRunning(local, remote) || base === lv && lineage(remote).includes(lv!)) return result('pull')
    return result('conflict')
  }
  if (complete(local) && !complete(remote)) {
    if (base === rv || (!base && advancesRunning(remote, local))) return result('push')
    return result('conflict')
  }
  if (base) {
    if (base === rv) return result('push')
    if (base === lv && lineage(remote).includes(lv!)) return result('pull')
    return result('conflict')
  }
  if (lineage(remote).includes(lv!)) return result('pull')
  if (advancesRunning(remote, local)) return result('push')
  if (advancesRunning(local, remote)) return result('pull')
  return result('conflict')
}
