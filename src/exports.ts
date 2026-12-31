import { stamp as time, type Memo } from './model'
export type TextFormat = 'txt' | 'markdown'
export const hasWords = (r: Memo) => r.parts.some((p) => p.words?.trim())
export const hasText = (r: Memo) => !!r.notes?.trim() || hasWords(r)
export function baseName(r: Memo) {
  const title = (r.filename?.replace(/\.[^.]+$/, '') || r.name || '')
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')
    .replace(/^\.+|[. ]+$/g, '')
  return title || '聽記'
}
export type Selection = { words: boolean; notes: boolean }
export function build(
  r: Memo,
  sel: Selection & { format?: TextFormat },
): { files: File[]; text: string } {
  if (sel.words && sel.notes && sel.format !== 'markdown') {
    const words = build(r, { words: true, notes: false })
    const notes = build(r, { words: false, notes: true })
    // Multi-file sharing must never silently fall back to one combined text.
    return { files: [...words.files, ...notes.files], text: '' }
  }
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
  return { files: out, text }
}
