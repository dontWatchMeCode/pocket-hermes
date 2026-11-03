<script setup lang="ts">
import type { ServerRequest } from '~~/third_party/hermes/json-rpc-channel'

const props = defineProps<{ controls: ServerRequest[], disabled: boolean }>()
const emit = defineEmits<{
  approve: [control: ServerRequest, choice: string]
  answer: [control: ServerRequest, qid: string, answer: string | null]
}>()

interface Question {
  qid: string
  question: string
  choices?: string[]
  multi_select?: boolean
}

function questions(control: ServerRequest): Question[] {
  const raw = control.params.questions
  if (!Array.isArray(raw)) return []
  return raw
    .filter((entry): entry is Question => !!entry && typeof entry.qid === 'string' && typeof entry.question === 'string')
    .map(entry => ({
      qid: entry.qid,
      question: entry.question,
      choices: Array.isArray(entry.choices) ? entry.choices.filter((choice): choice is string => typeof choice === 'string') : [],
      multi_select: entry.multi_select === true
    }))
}

function approvalChoices(control: ServerRequest): string[] {
  const raw = control.params.choices
  return Array.isArray(raw) ? raw.filter((choice): choice is string => ['once', 'session', 'always', 'deny'].includes(choice)) : ['once', 'deny']
}

const LABELS: Record<string, string> = { once: 'Allow once', session: 'Allow for session', always: 'Always allow', deny: 'Deny' }

function answer(control: ServerRequest, qid: string, value: string | null) {
  emit('answer', control, qid, value)
}

// `props` is read in the template; keep the reference explicit for the lint rule.
void props
</script>

<template>
  <section
    v-for="control in controls"
    :key="control.id"
    class="mb-3 max-h-72 overflow-y-auto rounded-xl border border-(--ui-border) bg-(--ui-bg-elevated) p-3"
    aria-live="polite"
  >
    <template v-if="control.method === 'approval'">
      <p class="mb-2 text-sm font-medium">
        Approval required
      </p>
      <p class="mb-2 whitespace-pre-wrap break-words text-sm">
        {{ control.params.description }}
      </p>
      <pre v-if="control.params.command" class="mb-3 max-h-32 overflow-auto whitespace-pre-wrap text-xs">{{ control.params.command }}</pre>
      <div class="flex flex-wrap gap-2">
        <UButton
          v-for="choice in approvalChoices(control)"
          :key="choice"
          :disabled="disabled"
          :color="choice === 'deny' ? 'neutral' : 'primary'"
          variant="soft"
          @click="emit('approve', control, choice)"
        >
          {{ LABELS[choice] }}
        </UButton>
      </div>
    </template>

    <div
      v-for="question in questions(control)"
      v-else
      :key="question.qid"
      class="mb-3 last:mb-0"
    >
      <ChatClarifyQuestion
        :question="question"
        :disabled="disabled"
        @answer="(qid, value) => answer(control, qid, value)"
      />
    </div>
  </section>
</template>
