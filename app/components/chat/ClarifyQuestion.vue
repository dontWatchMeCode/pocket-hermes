<script setup lang="ts">
import type { Question } from '~~/shared/clarify'

const props = defineProps<{ question: Question, disabled: boolean }>()
const emit = defineEmits<{ answer: [qid: string, value: string | null] }>()

// Local to this question: unmounting the card throws half-typed answers away instead of
// carrying them into the next one.
const picked = ref<string[]>([])
const draft = ref('')
const labelId = useId()

function toggle(choice: string) {
  picked.value = picked.value.includes(choice)
    ? picked.value.filter(item => item !== choice)
    : [...picked.value, choice]
}

// A multi-select answers as a JSON array (Desktop does the same); empty means "none of these".
function sendMulti() {
  const values = [...picked.value, draft.value.trim()].filter(Boolean)
  emit('answer', props.question.qid, values.length ? JSON.stringify(values) : null)
}

function sendFree() {
  const value = draft.value.trim()
  if (value) emit('answer', props.question.qid, value)
}
</script>

<template>
  <div class="space-y-2">
    <p :id="labelId" class="text-sm font-medium">
      {{ question.question }}
    </p>

    <div
      v-if="question.choices?.length && !question.multi_select"
      class="flex flex-wrap gap-2"
      role="group"
      :aria-labelledby="labelId"
    >
      <UButton
        v-for="choice in question.choices"
        :key="choice"
        class="min-h-10"
        :disabled="disabled"
        color="neutral"
        variant="soft"
        @click="emit('answer', question.qid, choice)"
      >
        {{ choice }}
      </UButton>
    </div>

    <template v-else-if="question.choices?.length">
      <div class="flex flex-wrap gap-2" role="group" :aria-labelledby="labelId">
        <UButton
          v-for="choice in question.choices"
          :key="choice"
          class="min-h-10"
          :disabled="disabled"
          :color="picked.includes(choice) ? 'primary' : 'neutral'"
          :variant="picked.includes(choice) ? 'solid' : 'soft'"
          :icon="picked.includes(choice) ? 'i-lucide-check' : undefined"
          :aria-pressed="picked.includes(choice)"
          @click="toggle(choice)"
        >
          {{ choice }}
        </UButton>
      </div>
      <UInput
        v-model="draft"
        :disabled="disabled"
        class="w-full"
        placeholder="Anything else? (optional)"
        :aria-labelledby="labelId"
        @keydown.enter.prevent="sendMulti"
      />
      <UButton
        class="min-h-10"
        :disabled="disabled"
        @click="sendMulti"
      >
        Answer
      </UButton>
    </template>

    <form v-else class="space-y-2" @submit.prevent="sendFree">
      <UTextarea
        v-model="draft"
        :disabled="disabled"
        class="w-full"
        placeholder="Your answer…"
        :aria-labelledby="labelId"
      />
      <UButton
        class="min-h-10"
        type="submit"
        :disabled="disabled || !draft.trim()"
      >
        Answer
      </UButton>
    </form>
  </div>
</template>
