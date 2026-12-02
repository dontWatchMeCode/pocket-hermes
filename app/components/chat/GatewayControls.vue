<script setup lang="ts">
import type { ServerRequest } from '~~/third_party/hermes/json-rpc-channel'
import { unansweredQuestions } from '~~/shared/clarify'

const props = defineProps<{ controls: ServerRequest[], disabled: boolean }>()
const emit = defineEmits<{
  approve: [control: ServerRequest, choice: string]
  answer: [control: ServerRequest, qid: string, answer: string | null]
}>()

function questions(control: ServerRequest) {
  return unansweredQuestions(control.params.questions, control.params.answers)
}

// A replay can arrive with every question already answered elsewhere: leave no empty card.
const shown = computed(() => props.controls.filter(control =>
  control.method === 'approval' || questions(control).length > 0))

function approvalChoices(control: ServerRequest): string[] {
  const raw = control.params.choices
  return Array.isArray(raw) ? raw.filter((choice): choice is string => ['once', 'session', 'always', 'deny'].includes(choice)) : ['once', 'deny']
}

const LABELS: Record<string, string> = { once: 'Allow once', session: 'Allow for session', always: 'Always allow', deny: 'Deny' }
</script>

<template>
  <!-- The live region must exist before a card lands in it, or the card is not announced. -->
  <div aria-live="polite">
    <section
      v-for="control in shown"
      :key="control.id"
      class="mb-3 max-h-72 overflow-y-auto rounded-xl border border-(--ui-border) bg-(--ui-bg-elevated) p-3"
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
        v-for="question in questions(control).slice(0, 1)"
        v-else
        :key="question.qid"
        class="mb-3 last:mb-0"
      >
        <ChatClarifyQuestion
          :question="question"
          :disabled="disabled"
          @answer="(qid, value) => emit('answer', control, qid, value)"
        />
      </div>
    </section>
  </div>
</template>
