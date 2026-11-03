import type { ChatMessage } from '~~/shared/chat'

const markdown = [
  '# Rendering check',
  '',
  'Text with **bold**, _italic_, `inline code` and a [link](https://example.com).',
  '',
  '- list item one',
  '- list item two with `code`',
  '',
  '```ts',
  'const answer = 42',
  'console.log(answer)',
  '```',
  '',
  '| column | value |',
  '| --- | --- |',
  '| answer | 42 |',
  '> quoted line',
  '',
  'Trailing paragraph so the block spacing is visible.'
].join('\n')

const runningTool = {
  type: 'data-tool' as const,
  data: {
    callId: 'mock-running',
    name: 'terminal',
    label: 'sleep 40',
    state: 'running' as const,
    input: { command: 'sleep 40' }
  }
}

export function mockMessages(): ChatMessage[] {
  return [
    { id: 'mock-user-1', role: 'user', parts: [{ type: 'text', text: 'Show me how messages render.' }] },
    {
      id: 'mock-assistant-1',
      role: 'assistant',
      parts: [
        { type: 'reasoning', text: 'The user wants a rendering check, so show every block type at once.', state: 'done' },
        { type: 'text', text: markdown, state: 'done' },
        {
          type: 'data-tool',
          data: {
            callId: 'mock-done',
            name: 'terminal',
            label: 'date +%s',
            state: 'completed',
            input: { command: 'date +%s' },
            output: '1793699980',
            duration: 0.3
          }
        },
        {
          type: 'data-tool',
          data: {
            callId: 'mock-failed',
            name: 'read_file',
            label: 'SOUL.md',
            state: 'failed',
            input: { path: 'SOUL.md' },
            output: '{"error":"File not found: SOUL.md"}'
          }
        },
        {
          type: 'data-tool',
          data: { callId: 'mock-stopped', name: 'terminal', label: 'sleep 40', state: 'interrupted', input: { command: 'sleep 40' } }
        },
        { type: 'text', text: 'Three tool states above: completed, failed, interrupted.', state: 'done' }
      ]
    }
  ]
}

export function mockRunning(): ChatMessage[] {
  return [
    {
      id: 'mock-assistant-live',
      role: 'assistant',
      parts: [
        { type: 'reasoning', text: 'Working on it.', state: 'streaming' },
        { type: 'text', text: 'Running the command you asked for…', state: 'streaming' },
        runningTool
      ]
    }
  ]
}

/** Shape the approval card expects; nothing is sent anywhere. */
export function mockApproval() {
  return {
    id: 'mock-approval',
    method: 'approval',
    params: { session_id: 'mock', command: 'rm -rf build', description: 'Delete the build directory?', choices: ['once', 'session', 'deny'] },
    replayed: false,
    respond: () => {},
    fail: () => {},
    decline: () => {}
  }
}

export function mockQuestion() {
  return {
    id: 'mock-question',
    method: 'clarify',
    params: {
      session_id: 'mock',
      questions: [
        { qid: 'q1', question: 'Which environment should this run against?', choices: ['staging', 'production', 'local'] },
        { qid: 'q2', question: 'Which checks should run?', choices: ['lint', 'tests', 'docs'], multi_select: true },
        { qid: 'q3', question: 'Anything else I should know?' }
      ]
    },
    replayed: false,
    respond: () => {},
    fail: () => {},
    decline: () => {}
  }
}
