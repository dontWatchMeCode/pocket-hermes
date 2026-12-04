<script setup lang="ts">
import type { ServerRequest } from '~~/third_party/hermes/json-rpc-channel'
import { unansweredQuestions } from '~~/shared/clarify'

const props = defineProps<{ controls: ServerRequest[], disabled: boolean }>()
const emit = defineEmits<{
  approve: [control: ServerRequest, choice: string]
  answer: [control: ServerRequest, qid: string, answer: string | null]
  /** A card (or question) went away and took the focus with it. */
  vacated: []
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

const root = useTemplateRef<HTMLElement>('root')
// One key per visible question; one that disappears was most likely just answered. Focus
// follows to the card's next question, and leaves the cards only when its card is gone.
const keys = computed(() => shown.value.map(control => `${control.id}:${questions(control)[0]?.qid ?? ''}`))
watch(keys, (next, previous) => {
  const active = document.activeElement
  if (active && active !== document.body) return
  const gone = previous.filter(key => !next.includes(key))
  if (!gone.length) return
  // Touch: a focused text field would raise the keyboard uninvited.
  const focusable = matchMedia('(pointer: fine)').matches ? 'button:not(:disabled), input, textarea' : 'button:not(:disabled)'
  for (const key of gone) {
    const id = key.slice(0, key.lastIndexOf(':'))
    const card = root.value?.querySelector<HTMLElement>(`[data-control="${CSS.escape(id)}"]`)
    const target = card?.querySelector<HTMLElement>(focusable)
    if (target) {
      target.focus()
      return
    }
  }
  emit('vacated')
}, { flush: 'post' })

const LABELS: Record<string, string> = { once: 'Allow once', session: 'Allow for session', always: 'Always allow', deny: 'Deny' }

// `always` writes a permanent rule to the gateway config: it never fires from one tap. The
// confirm step is per card, so two cards asking at once confirm independently.
const confirming = ref('')
function choose(control: ServerRequest, choice: string) {
  if (choice === 'always') {
    confirming.value = confirming.value === control.id ? '' : control.id
    return
  }
  confirming.value = ''
  emit('approve', control, choice)
}
function confirmAlways(control: ServerRequest) {
  confirming.value = ''
  emit('approve', control, 'always')
}
</script>

<template>
  <!-- The live region must exist before a card lands in it, or the card is not announced. -->
  <div ref="root" aria-live="polite">
    <section
      v-for="control in shown"
      :key="control.id"
      :data-control="control.id"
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
        <div v-if="confirming === control.id" class="mb-2 text-sm text-(--chat-muted)">
          Allow commands like this permanently? This writes a rule the gateway keeps.
        </div>
        <div class="flex flex-wrap gap-2">
          <template v-if="confirming === control.id">
            <UButton
              class="min-h-10"
              :disabled="disabled"
              color="primary"
              variant="soft"
              @click="confirmAlways(control)"
            >
              Yes, always allow
            </UButton>
            <UButton
              class="min-h-10"
              :disabled="disabled"
              color="neutral"
              variant="soft"
              @click="confirming = ''"
            >
              Cancel
            </UButton>
          </template>
          <template v-else>
            <UButton
              v-for="choice in approvalChoices(control)"
              :key="choice"
              class="min-h-10"
              :disabled="disabled"
              :color="choice === 'deny' ? 'neutral' : 'primary'"
              variant="soft"
              @click="choose(control, choice)"
            >
              {{ LABELS[choice] }}
            </UButton>
          </template>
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
