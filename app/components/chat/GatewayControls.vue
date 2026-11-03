<script setup lang="ts">
import type { ServerRequest } from '~~/third_party/hermes/json-rpc-channel'

defineProps<{ controls: ServerRequest[], disabled: boolean }>()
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

const drafts = reactive<Record<string, string>>({})
const picked = reactive<Record<string, string[]>>({})
const key = (control: ServerRequest, qid: string) => `${control.id}-${qid}`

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

function isPicked(control: ServerRequest, question: Question, choice: string) {
  return picked[key(control, question.qid)]?.includes(choice) ?? false
}

function toggle(control: ServerRequest, question: Question, choice: string) {
  const id = key(control, question.qid)
  const current = picked[id] ?? []
  picked[id] = current.includes(choice) ? current.filter(item => item !== choice) : [...current, choice]
}

// The wire answer for a multi-select is a JSON array of strings (Desktop does the same);
// an empty selection is a valid "none of these" answer.
function sendMulti(control: ServerRequest, question: Question) {
  const id = key(control, question.qid)
  const values = [...(picked[id] ?? []), (drafts[id] ?? '').trim()].filter(Boolean)
  emit('answer', control, question.qid, values.length ? JSON.stringify(values) : null)
}

function sendFree(control: ServerRequest, question: Question) {
  const value = (drafts[key(control, question.qid)] ?? '').trim()
  if (!value) return
  emit('answer', control, question.qid, value)
}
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
          {{ { once: 'Allow once', session: 'Allow for session', always: 'Always allow', deny: 'Deny' }[choice] }}
        </UButton>
      </div>
    </template>

    <template v-else>
      <div v-for="question in questions(control)" :key="question.qid" class="mb-3 space-y-2 last:mb-0">
        <p class="text-sm font-medium">
          {{ question.question }}
        </p>

        <!-- Single choice: pick one, answered immediately. -->
        <div v-if="question.choices?.length && !question.multi_select" class="flex flex-wrap gap-2">
          <UButton
            v-for="choice in question.choices"
            :key="choice"
            :disabled="disabled"
            color="neutral"
            variant="soft"
            @click="emit('answer', control, question.qid, choice)"
          >
            {{ choice }}
          </UButton>
        </div>

        <!-- Multi choice: toggle, then confirm. -->
        <template v-else-if="question.choices?.length">
          <div class="flex flex-wrap gap-2">
            <UButton
              v-for="choice in question.choices"
              :key="choice"
              :disabled="disabled"
              :color="isPicked(control, question, choice) ? 'primary' : 'neutral'"
              :variant="isPicked(control, question, choice) ? 'solid' : 'soft'"
              :icon="isPicked(control, question, choice) ? 'i-lucide-check' : undefined"
              @click="toggle(control, question, choice)"
            >
              {{ choice }}
            </UButton>
          </div>
          <UInput
            v-model="drafts[key(control, question.qid)]"
            :disabled="disabled"
            class="w-full"
            placeholder="Anything else? (optional)"
            @keydown.enter.prevent="sendMulti(control, question)"
          />
          <UButton :disabled="disabled" @click="sendMulti(control, question)">
            Answer
          </UButton>
        </template>

        <!-- Open question. -->
        <form v-else class="space-y-2" @submit.prevent="sendFree(control, question)">
          <UTextarea
            v-model="drafts[key(control, question.qid)]"
            :disabled="disabled"
            class="w-full"
            placeholder="Your answer…"
          />
          <UButton type="submit" :disabled="disabled || !drafts[key(control, question.qid)]?.trim()">
            Answer
          </UButton>
        </form>
      </div>
    </template>
  </section>
</template>
