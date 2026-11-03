import assert from 'node:assert/strict'
import { test } from 'node:test'
import { afterAnswer, unansweredQuestions } from '../shared/clarify.ts'
import { gatewayMethods, MUTATION_METHODS } from '../server/utils/gateway-policy.ts'
import { MAX_PINS, SESSION_ID } from '../server/utils/session-id.ts'

const QUESTIONS = [
  { qid: 'q1', question: 'First?' },
  { qid: 'q2', question: 'Second?', choices: ['a', 'b'] },
  { qid: 'q3', question: 'Third?', multi_select: true }
]

test('locked answers are not asked again, even when the value is null', () => {
  const open = unansweredQuestions(QUESTIONS, { q1: 'done', q2: null })
  assert.deepEqual(open.map(question => question.qid), ['q3'])
  // A replay with no answers still shows everything.
  assert.equal(unansweredQuestions(QUESTIONS, undefined).length, 3)
  assert.deepEqual(unansweredQuestions(QUESTIONS, {}).map(question => question.qid), ['q1', 'q2', 'q3'])
})

test('malformed questions are dropped instead of rendering a blank card', () => {
  const open = unansweredQuestions([null, {}, { qid: 'q1' }, QUESTIONS[0]], null)
  assert.deepEqual(open.map(question => question.qid), ['q1'])
})

test('answering removes that question even when the backend omits remaining', () => {
  const { questions, done } = afterAnswer(QUESTIONS, 'q1', null, false)
  assert.deepEqual(questions.map(question => question.qid), ['q2', 'q3'])
  assert.equal(done, false)
})

test('remaining prunes the other questions and an empty list ends the batch', () => {
  const { questions, done } = afterAnswer(QUESTIONS, 'q1', ['q3'], false)
  assert.deepEqual(questions.map(question => question.qid), ['q3'])
  assert.equal(done, false)

  const finished = afterAnswer(QUESTIONS, 'q3', [], false)
  assert.equal(finished.done, true)
  assert.deepEqual(finished.questions, [])
})

test('expired ends the batch whatever remaining says', () => {
  const { done } = afterAnswer(QUESTIONS, 'q1', ['q2'], true)
  assert.equal(done, true)
})

test('every read-only mutation is an allowlisted method', () => {
  for (const method of MUTATION_METHODS) {
    assert.ok(method in gatewayMethods, `${method} is refused in read-only but not allowlisted`)
  }
})

test('session ids share one grammar and the pin cap stays in range', () => {
  for (const id of ['abc', 'ses_01J.abc:def-1']) assert.match(id, SESSION_ID)
  for (const id of ['', '../etc', 'a/b', 'x'.repeat(201)]) assert.doesNotMatch(id, SESSION_ID)
  assert.ok(MAX_PINS > 0)
})
