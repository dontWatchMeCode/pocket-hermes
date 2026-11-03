<script setup lang="ts">
import type { ServerRequest } from '~~/third_party/hermes/json-rpc-channel'

defineProps<{ controls: ServerRequest[], disabled: boolean }>()
const emit = defineEmits<{
  approve: [control: ServerRequest, choice: string]
  answer: [control: ServerRequest, qid: string, answer: string]
}>()
const answers = ref<Record<string, string>>({})

function questions(control: ServerRequest) {
  const raw = control.params.questions
  if (!Array.isArray(raw)) return []
  return raw.filter((entry): entry is { qid: string, question: string, choices?: string[] } =>
    entry && typeof entry.qid === 'string' && typeof entry.question === 'string')
}
function choices(control: ServerRequest) {
  const raw = control.params.choices
  return Array.isArray(raw) ? raw.filter((choice): choice is string => ['once', 'session', 'always', 'deny'].includes(choice)) : ['once', 'deny']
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
          v-for="choice in choices(control)"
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
    <form
      v-for="question in questions(control)"
      v-else
      :key="question.qid"
      class="mb-3 space-y-2 last:mb-0"
      @submit.prevent="emit('answer', control, question.qid, answers[`${control.id}-${question.qid}`] ?? '')"
    >
      <label :for="`${control.id}-${question.qid}`" class="block text-sm font-medium">{{ question.question }}</label>
      <p v-if="question.choices?.length" class="text-xs text-neutral-400">
        {{ question.choices.join(' · ') }}
      </p>
      <UTextarea
        :id="`${control.id}-${question.qid}`"
        v-model="answers[`${control.id}-${question.qid}`]"
        :disabled="disabled"
        class="w-full"
        placeholder="Your answer…"
      />
      <UButton type="submit" :disabled="disabled || !answers[`${control.id}-${question.qid}`]?.trim()">
        Answer
      </UButton>
    </form>
  </section>
</template>
