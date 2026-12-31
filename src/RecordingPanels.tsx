import { CircleAlert, FileText, ListChecks, LoaderCircle } from 'lucide-react'
import { stamp, type Slice } from './model'
import type { Selection } from './exports'

type ExportProps = {
  chosen: Selection
  available: Selection
  busy: boolean
  stale: boolean
  warning: boolean
  onToggle: (key: keyof Selection) => void
}

export function ExportChoices({ chosen, available, busy, stale, warning, onToggle }: ExportProps) {
  function option(key: keyof Selection, title: string, detail: string) {
    return (
      <label className="choice">
        <span className="tile" aria-hidden="true">
          {key === 'notes' ? <ListChecks /> : <FileText />}
        </span>
        <span className="optionLabel">
          <b>{title}</b>
          <small>{available[key] ? detail : '尚無' + title}</small>
        </span>
        <input type="checkbox" aria-label={title} checked={chosen[key]}
          disabled={!available[key] || busy} onChange={() => onToggle(key)} />
      </label>
    )
  }
  return (
    <div className="choices" role="group" aria-label="匯出內容">
      {option('notes', '會議統整', stale ? '逐字稿已變更，請核對' : '重點、決議與待辦')}
      {option('words', '逐字稿', warning ? '部分內容待核對' : '含時間標記')}
    </div>
  )
}

type ProgressProps = {
  slices?: Slice[]
  active?: number
  stage?: number
  heading: string
  status?: string
  running: boolean
}

export function SegmentProgress({
  slices = [], active = -1, stage, heading, status, running,
}: ProgressProps) {
  // Keep original positions even when completed rows disappear.
  const remaining = slices.map((slice, index) => ({ slice, index }))
    .filter(({ slice }) => !slice.result)
  return (
    <div className="segmentProgress">
      {running ? <LoaderCircle className="spin" aria-hidden="true" /> :
        <CircleAlert className="pausedIcon" aria-hidden="true" />}
      <h1>{heading}</h1>
      {stage !== undefined && (
        <progress aria-label="轉寫進度" max={1} value={stage < 1 ? stage : undefined} />
      )}
      {status && <p role="status">{status}</p>}
      {remaining.length > 0 && stage !== 1 && (
        <ol className="segmentList" aria-label="未完成的段落" key={remaining[0].index}>
          {remaining.map(({ slice, index }) => {
            const current = index === active
            const failed = !!slice.failure && !current
            const state = failed ? 'failed' : current || slice.task ? 'active' : ''
            return (
              <li key={index} className={state} aria-current={current ? 'step' : undefined}>
                <span>第 {index + 1} 段</span>
                <span>{stamp(slice.start)}–{stamp(slice.end)}</span>
                <strong>{failed ? '失敗' : slice.task ? '轉寫中' : current ? '準備中' : '待送出'}</strong>
                {failed && <span className="failureDetail" role="alert">{slice.failure}</span>}
              </li>
            )
          })}
        </ol>
      )}
    </div>
  )
}
