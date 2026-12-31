import { stamp as time, type Memo } from './model'
export type TextFormat = 'txt' | 'markdown'
export const hasWords = (r: Memo) => r.parts.some((p) => p.words?.trim())
export const hasText = (r: Memo) => !!r.notes?.trim() || hasWords(r)
export function baseName(r: Memo) {
  const title = (r.name || '')
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')
    .replace(/^\.+|[. ]+$/g, '')
  return Array.from(title || '聽記')
    .slice(0, 50)
    .join('')
}
export function build(
  r: Memo,
  source: Blob | undefined,
  sel: { notes: boolean; words: boolean; audio: boolean; format?: TextFormat },
) {
  const out = [],
    sections = [],
    title = baseName(r),
    format: TextFormat = sel.format === 'markdown' ? 'markdown' : 'txt'
  if (sel.notes) {
    if (!r.notes?.trim()) throw Error('請先填寫會議統整。')
    sections.push(['會議統整', r.notes.trim()])
  }
  if (sel.words) {
    if (!hasWords(r)) throw Error('目前沒有可匯出的逐字稿。')
    sections.push([
      r.done ? '完整逐字稿' : '逐字稿（未完成）',
      r.parts
        .map((p) => {
          const body = p.words?.trim() || '〔未辨識出文字〕'
          if (p.start == null) return body
          const mark = '[' + time(p.start) + ']'
          return format === 'markdown'
            ? '**' + mark + '** ' + body
            : mark + ' ' + body
        })
        .join('\n\n'),
    ])
  }
  let text = ''
  if (sections.length) {
    if (format === 'markdown') {
      const heading = '# ' + ((r.name || '').trim() || '聽記')
      const meta = [
        '- 時長：' + time(r.duration),
        '- 建立時間：' +
          new Date(r.created).toLocaleString('zh-TW', {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          }),
      ].join('\n')
      const blocks = sections.map(([label, v]) => {
        const notice =
          label === '會議統整' && r.stale
            ? '> 逐字稿有變更，請核對統整。\n\n'
            : label !== '會議統整' && r.warning
              ? '> 部分內容待核對原音。\n\n'
              : ''
        return '## ' + label + '\n\n' + notice + v
      })
      text = [heading, meta, ...blocks].join('\n\n')
    } else {
      text = sections
        .map(([label, v]) => {
          const notice =
            label === '會議統整' && r.stale
              ? '※ 逐字稿有變更，請核對統整。\n\n'
              : label !== '會議統整' && r.warning
                ? '※ 部分內容待核對原音。\n\n'
                : ''
          return sections.length === 1
            ? notice + v
            : '【' + label + '】\n' + notice + v
        })
        .join('\n\n')
    }
  }
  if (text) {
    const ext = format === 'markdown' ? '.markdown' : '.txt'
    const mime = format === 'markdown' ? 'text/markdown' : 'text/plain'
    const payload = format === 'markdown' ? text + '\n' : '\uFEFF' + text + '\n'
    const outName =
      sections.length > 1
        ? title + '-匯總' + ext
        : sections[0][0] === '會議統整'
          ? title + '-會議統整' + ext
          : title + '-逐字稿' + ext
    out.push(
      new File([payload], outName, { type: mime }),
    )
  }
  if (sel.audio) {
    if (!source?.size) throw Error('找不到錄音，請重新選取原始檔案。')
    const ext = (
      (source instanceof File ? source.name : '') ||
      r.filename ||
      ''
    )
      .split('.')
      .at(-1)!
      .toLowerCase()
    const kind = ['m4a', 'wav', 'mp3', 'mp4', 'aac'].includes(ext) ? ext : 'm4a'
    const type =
      { wav: 'audio/wav', mp3: 'audio/mpeg', aac: 'audio/aac' }[kind] ||
      'audio/mp4'
    out.push(
      new File([source], title + '-原始錄音.' + kind, {
        type,
        lastModified:
          (source instanceof File ? source.lastModified : 0) || Date.now(),
      }),
    )
  }
  return { files: out, text }
}
// ZIP store mode, UTF-8 names. Read 1 MiB per step, reuse the original Blob for data.
const table = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let k = 0; k < 8; k++) i = i & 1 ? 0xedb88320 ^ (i >>> 1) : i >>> 1
  return i >>> 0
})
export async function archive(
  files: File[],
  name: string,
  progress: (v: number) => void = () => {},
) {
  const local = [],
    central = [],
    enc = new TextEncoder(),
    now = new Date()
  const date =
    ((now.getFullYear() - 1980) << 9) |
    ((now.getMonth() + 1) << 5) |
    now.getDate()
  const clock =
    (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)
  let offset = 0,
    cdlen = 0,
    read = 0,
    total = files.reduce((s, f) => s + f.size, 0)
  if (total >= 0xffff0000) throw Error('檔案太大，請分開下載文字及錄音。')
  for (const f of files) {
    let crc = 0xffffffff
    for (let p = 0; p < f.size; p += 1048576) {
      const a = new Uint8Array(await f.slice(p, p + 1048576).arrayBuffer())
      for (let i = 0; i < a.length; i++)
        crc = (crc >>> 8) ^ table[(crc ^ a[i]) & 255]
      read += a.length
      progress(Math.round((read * 100) / total))
    }
    const n = enc.encode(f.name)
    const header = (dir: boolean) => {
      let raw = new Uint8Array(dir ? 46 : 30),
        v = new DataView(raw.buffer),
        i = 0
      const u16 = (x: number) => {
          v.setUint16(i, x, true)
          i += 2
        },
        u32 = (x: number) => {
          v.setUint32(i, x, true)
          i += 4
        }
      u32(dir ? 0x02014b50 : 0x04034b50)
      if (dir) u16(20)
      u16(20)
      u16(2048)
      u16(0)
      u16(clock)
      u16(date)
      u32(crc ^ 0xffffffff)
      u32(f.size)
      u32(f.size)
      u16(n.length)
      if (dir) v.setUint32(42, offset, true)
      return raw
    }
    local.push(header(false), n, f)
    central.push(header(true), n)
    offset += 30 + n.length + f.size
    cdlen += 46 + n.length
  }
  let end = new Uint8Array(22),
    v = new DataView(end.buffer)
  v.setUint32(0, 0x06054b50, true)
  v.setUint16(8, files.length, true)
  v.setUint16(10, files.length, true)
  v.setUint32(12, cdlen, true)
  v.setUint32(16, offset, true)
  return new File([...local, ...central, end], name + '.zip', {
    type: 'application/zip',
  })
}
