import type { ServerRequest } from '~~/third_party/hermes/json-rpc-channel'
import { randomId } from '../../shared/ids.ts'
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

/** Just the running turn, so it can be appended to any fixture. */
export const mockRunningTurn = (): ChatMessage[] => [
  {
    id: `mock-user-${randomId()}`,
    role: 'user',
    parts: [{ type: 'text', text: 'Run it again, and keep me posted.' }]
  },
  {
    id: `mock-assistant-${randomId()}`,
    role: 'assistant',
    parts: [
      { type: 'reasoning', text: 'Working on it.', state: 'streaming' },
      { type: 'text', text: 'Running the command you asked for…', state: 'streaming' },
      {
        type: 'data-tool',
        data: {
          callId: 'mock-running',
          name: 'terminal',
          label: 'sleep 40',
          state: 'running',
          input: { command: 'sleep 40' }
        }
      }
    ]
  }
]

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

/** A running turn appended to the transcript, so follow-scroll and growth can be judged. */
export function mockRunning(): ChatMessage[] {
  return [...mockMessages(), ...mockRunningTurn()]
}

/** Many turns, to judge scroll, sticky composer overlap and the "Load older" rhythm. */
export function mockLongTranscript(): ChatMessage[] {
  const turns: ChatMessage[] = []
  for (let index = 0; index < 14; index++) {
    turns.push({
      id: `mock-long-user-${index}`,
      role: 'user',
      parts: [{ type: 'text', text: `Check ${index + 1}: how does a longer prompt wrap on a narrow phone at this width?` }]
    })
    turns.push({
      id: `mock-long-assistant-${index}`,
      role: 'assistant',
      parts: [
        { type: 'reasoning', text: `Thinking about check ${index + 1}.`, state: 'done' },
        {
          type: 'data-tool',
          data: {
            callId: `mock-long-tool-${index}`,
            name: 'search_files',
            label: 'search_files',
            state: 'completed',
            input: { query: 'segment' },
            output: 'src/segment.ts\nsrc/stream.ts',
            duration: 0.2
          }
        },
        { type: 'text', text: `Result ${index + 1}: two files matched, both listed above.`, state: 'done' }
      ]
    })
  }
  return turns
}

/** Shape the approval card expects; nothing is sent anywhere. */
export function mockApproval(): ServerRequest {
  return {
    id: 'mock-approval',
    method: 'approval',
    params: {
      session_id: 'mock',
      command: 'rm -rf build',
      description: 'Delete the build directory?',
      choices: ['once', 'session', 'always', 'deny']
    },
    replayed: false,
    respond: () => {},
    fail: () => {},
    decline: () => {}
  } as ServerRequest
}

export function mockQuestion(): ServerRequest {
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
  } as ServerRequest
}
