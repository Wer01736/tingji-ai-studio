import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup as render } from 'react-dom/server'
import { ExportChoices, SegmentProgress } from '../src/RecordingPanels.tsx'
import type { Slice } from '../src/model.ts'

const result = { done: true, warning: '', notes: '', parts: [{ words: '已完成' }] }
const slices: Slice[] = [0, 900, 1800, 2700].map(start => ({
  start, end: start + 900, offset: start,
}))

test('轉寫保留轉圈與時間，已完成的段落消失，後續段號不變', () => {
  const html = render(createElement(SegmentProgress, {
    slices: [{...slices[0], result}, {...slices[1], task: 'job'}, ...slices.slice(2)],
    heading: '轉寫進度 25%', active: 1, stage: .25, running: true,
  }))
  assert.match(html, /class="[^"]*\bspin\b[^"]*"/)
  assert.doesNotMatch(html, /第 1 段/)
  assert.match(html, /第 2 段.*15:00–30:00.*轉寫中/)
  assert.match(html, /第 4 段.*待送出/)
  assert.equal(html.match(/<li /g)?.length, 3)
  const done = render(createElement(SegmentProgress, {
    slices: slices.map(s => ({...s, result})), heading: '統整中', stage: 1, running: true,
  }))
  assert.doesNotMatch(done, /<ol/)
})

test('失敗時標出原因，重試時恢復轉寫狀態，單段也會顯示', () => {
  const data = [{...slices[0], failure: '處理逾時'}]
  const stopped = render(createElement(SegmentProgress, {
    slices: data, heading: '已暫停', running: false,
  }))
  assert.match(stopped, /class="failed".*第 1 段.*失敗.*role="alert">處理逾時/)
  assert.doesNotMatch(stopped, /class="[^"]*\bspin\b[^"]*"/)
  const retry = render(createElement(SegmentProgress, {
    slices: data, heading: '轉寫進度', running: true, active: 0,
  }))
  assert.match(retry, /class="[^"]*\bspin\b[^"]*".*準備中/)
  assert.doesNotMatch(retry, /處理逾時|class="failed"/)
})

test('匯出整列可點，會議統整在上、逐字稿在下，兩項可獨立勾選', () => {
  const choices = (notes: boolean) => render(createElement(ExportChoices, {
    chosen: { words: true, notes }, available: { words: true, notes: true },
    busy: false, stale: false, warning: false, onToggle: () => {},
  }))
  const rows = choices(false).match(/<label class="choice">.*?<\/label>/g) || []
  assert.equal(rows.length, 2)
  assert.match(rows[0], /會議統整.*type="checkbox"/)
  assert.doesNotMatch(rows[0], / checked/)
  assert.match(rows[1], /逐字稿.*type="checkbox".* checked/)
  assert.equal(choices(true).match(/ checked/g)?.length, 2)
})
