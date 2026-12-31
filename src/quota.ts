// Reset time helper for Google Gemini API daily quotas (midnight America/Los_Angeles).
// Note: Google does not expose a live remaining quota endpoint per API key,
// so reset guidance is shown only when a quota/rate-limit error actually occurs.

const ptDateFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

const ptClockFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  hour12: false,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})

export function getPtDayKey(now: Date = new Date()): string {
  const parts = ptDateFmt.formatToParts(now)
  const y = parts.find((p) => p.type === 'year')?.value || '1970'
  const m = parts.find((p) => p.type === 'month')?.value || '01'
  const d = parts.find((p) => p.type === 'day')?.value || '01'
  return `${y}-${m}-${d}`
}

function ptOffsetMs(date: Date): number {
  const parts = ptClockFmt.formatToParts(date)
  const get = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value || 0)
  let hour = get('hour')
  if (hour === 24) hour = 0
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    hour,
    get('minute'),
    get('second'),
  )
  return asUtc - Math.floor(date.getTime() / 1000) * 1000
}

export function nextPtReset(now: Date = new Date()): Date {
  const [y, m, d] = getPtDayKey(now).split('-').map(Number)
  const tomorrowMidnightUtcApprox = Date.UTC(y, m - 1, d + 1, 0, 0, 0)
  // Two-step refinement handles PST/PDT daylight-saving transitions accurately.
  const first =
    tomorrowMidnightUtcApprox - ptOffsetMs(new Date(tomorrowMidnightUtcApprox))
  const second = tomorrowMidnightUtcApprox - ptOffsetMs(new Date(first))
  return new Date(second)
}

export function formatResetTime(now: Date = new Date()): string {
  const reset = nextPtReset(now)
  const localDay = (d: Date) =>
    `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
  const prefix = localDay(reset) === localDay(now) ? '今日' : '明日'
  const clock = reset.toLocaleTimeString('zh-TW', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  return `${prefix} ${clock}`
}

export function isQuotaMessage(text?: string): boolean {
  return !!text && /額度|RESOURCE_EXHAUSTED|rate_limit|too_many_requests|429/i.test(text)
}
