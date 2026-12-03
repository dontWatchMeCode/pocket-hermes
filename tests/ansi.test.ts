import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stripAnsi } from '../shared/ansi.ts'

const ESC = String.fromCharCode(27)
const BEL = String.fromCharCode(7)

test('colour and cursor CSI sequences are removed', () => {
  assert.equal(stripAnsi(`${ESC}[31mred${ESC}[0m plain`), 'red plain')
  assert.equal(stripAnsi(`${ESC}[1;38;5;208mbold${ESC}[m`), 'bold')
  assert.equal(stripAnsi(`a${ESC}[2Kb${ESC}[1Ac`), 'abc')
})

test('OSC payloads go, whether BEL or ST terminated', () => {
  assert.equal(stripAnsi(`${ESC}]8;;https://example.com${BEL}label${ESC}]8;;${BEL} after`), 'label after')
  assert.equal(stripAnsi(`${ESC}]0;title${ESC}\\body`), 'body')
  assert.equal(stripAnsi(`${ESC}]8;;https://example.com${BEL}label`), 'label')
})

test('single ESC sequences and other string payloads are removed', () => {
  assert.equal(stripAnsi(`${ESC}creset`), 'reset')
  assert.equal(stripAnsi(`${ESC}(Bplain`), 'plain')
  assert.equal(stripAnsi(`${ESC}P1;2qdata${ESC}\\kept`), 'kept')
  // A sequence cut short at the end of the output leaves no tail behind.
  assert.equal(stripAnsi(`done${ESC}[12;`), 'done')
  assert.equal(stripAnsi(`done${ESC}`), 'done')
})

test('C0 controls are dropped but tab and newline survive layout', () => {
  assert.equal(stripAnsi('one\ntwo\tthree'), 'one\ntwo\tthree')
  assert.equal(stripAnsi(`a${String.fromCharCode(0)}b${String.fromCharCode(13)}c${String.fromCharCode(127)}d`), 'abcd')
})

test('plain text passes through untouched', () => {
  assert.equal(stripAnsi('ordinary tool output: 2 files changed'), 'ordinary tool output: 2 files changed')
  assert.equal(stripAnsi(''), '')
})
