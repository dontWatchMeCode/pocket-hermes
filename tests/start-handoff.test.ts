import assert from 'node:assert/strict'
import { test } from 'node:test'
import { handoffDraft } from '../shared/start-handoff.ts'

test('cancelled and failed navigation return the original file draft', async () => {
  const draft = { attachments: [new File(['a'], 'a.txt')] }
  const pending = { value: null as typeof draft | null }
  const restored: typeof draft[] = []
  async function failNavigation() {
    throw new Error('navigation failed')
  }
  for (const enter of [async () => false, failNavigation]) {
    await handoffDraft(pending, draft, async () => {
      assert.equal(pending.value, draft)
      return enter()
    }, item => restored.push(item)).catch(() => undefined)
    assert.equal(pending.value, null)
  }
  assert.equal(restored.length, 2)
  assert.ok(restored.every(item => item === draft))
})

test('a handoff that the destination consumed is not restored', async () => {
  const pending = { value: null as string | null }
  await handoffDraft(pending, 'draft', async () => {
    pending.value = null
    return false
  }, () => assert.fail('already consumed'))
})
