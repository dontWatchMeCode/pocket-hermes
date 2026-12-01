import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HistoryEdge } from '../shared/history-edge.ts'

test('reaching the top requests one page, not every readiness change or layout update', () => {
  const edge = new HistoryEdge()
  assert.equal(edge.reached(200, true), false)
  assert.equal(edge.reached(0, true), true)
  assert.equal(edge.reached(0, false), false)
  assert.equal(edge.reached(0, true), false)
  assert.equal(edge.reached(1, true), false)
  assert.equal(edge.reached(65, true), false)
  assert.equal(edge.reached(0, true), true)
})

test('a short page can be requested by upward input; manual loading also disarms the edge', () => {
  const edge = new HistoryEdge()
  assert.equal(edge.reached(0, false), false)
  assert.equal(edge.reached(0, true), true)
  assert.equal(edge.reached(0, true), false)
  edge.reached(100, true)
  edge.requested()
  assert.equal(edge.reached(0, true), false)
})
