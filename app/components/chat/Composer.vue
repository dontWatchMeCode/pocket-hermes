<script setup lang="ts">
import type { ComposerAttachment } from '~/composables/useChatAttachments'
import type { SuggestionRow } from '~/composables/useComposerCommands'
import { formatBytes, MAX_ATTACHMENTS } from '~~/shared/attachments'
import { isLocalChatCommand, parseSlashCommand } from '~~/shared/composer-triggers'

const modelValue = defineModel<string>({ default: '' })
const props = defineProps<{
  status: 'ready' | 'submitted' | 'streaming' | 'error'
  placeholder?: string
  disabled?: boolean
  /** Sending (including staging attachments) disables the controls without looking stopped. */
  sending?: boolean
  steeringPending?: boolean
  attachments?: ComposerAttachment[]
  canAttach?: boolean
  suggestions?: SuggestionRow[]
  suggestionIndex?: number
  suggestionsOpen?: boolean
  suggestionsLoading?: boolean
}>()
const emit = defineEmits<{
  submit: []
  stop: []
  addFiles: [files: File[]]
  removeAttachment: [id: string]
  caret: [text: string, position: number]
  suggestMove: [delta: number]
  suggestAccept: []
  suggestPick: [index: number]
  suggestClose: []
}>()

const textarea = ref<HTMLTextAreaElement | null>(null)
const suggestionList = ref<HTMLElement | null>(null)
const fileInput = ref<HTMLInputElement | null>(null)
// Previews the browser cannot decode (e.g. HEIC) fall back to an icon.
const brokenPreviews = reactive(new Set<string>())
const dragging = ref(false)
let dragDepth = 0
const busy = computed(() => ['submitted', 'streaming'].includes(props.status))
const chips = computed(() => props.attachments ?? [])
watch(() => chips.value.map(item => item.id), (ids) => {
  for (const id of brokenPreviews) if (!ids.includes(id)) brokenPreviews.delete(id)
})
const locked = computed(() => !!props.disabled || !!props.sending)
const canAddFiles = computed(() => !!props.canAttach && !locked.value)
const command = computed(() => parseSlashCommand(modelValue.value))
const commandLine = computed(() => !!command.value)
const awaitingSteer = computed(() => props.steeringPending && !isLocalChatCommand(command.value?.name))
// Mid-turn, typed words steer the reply; files wait for the turn to end.
const steering = computed(() => busy.value && !commandLine.value && !!modelValue.value.trim() && !chips.value.length)
const canSend = computed(() => !locked.value && !awaitingSteer.value
  && (commandLine.value || steering.value || !busy.value)
  && (!!modelValue.value.trim() || chips.value.length > 0))
const suggestionRows = computed(() => props.suggestions ?? [])

function resize() {
  const el = textarea.value
  if (!el) return
  el.style.height = 'auto'
  // CSS `max-height` caps it (a share of the visible height, so the keyboard shrinks it too).
  el.style.height = `${el.scrollHeight}px`
}

watch(modelValue, () => nextTick(resize))
watch(() => props.suggestionIndex, async () => {
  await nextTick()
  const active = suggestionList.value?.querySelector('[data-active="true"]')
  active?.scrollIntoView({ block: 'nearest' })
})

function emitCaret() {
  const el = textarea.value
  if (!el) return
  emit('caret', modelValue.value, el.selectionStart ?? modelValue.value.length)
}

function onInput() {
  resize()
  emitCaret()
}

function onKeyup(event: KeyboardEvent) {
  // Enter/Tab/Escape never move the caret, so they must never refresh a closed palette.
  if (['Enter', 'Tab', 'Escape'].includes(event.key)) return
  // Arrow keys only refresh while no palette is open (then they move the selection instead).
  if (props.suggestionsOpen && !props.suggestionsLoading && ['ArrowDown', 'ArrowUp'].includes(event.key)) return
  emitCaret()
}

function onKeydown(event: KeyboardEvent) {
  if ((props.suggestionsOpen || props.suggestionsLoading) && !event.isComposing) {
    if (event.key === 'Escape') {
      event.preventDefault()
      emit('suggestClose')
      return
    }
    if (props.suggestionsOpen && !props.suggestionsLoading && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      emit('suggestMove', event.key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (props.suggestionsOpen && !props.suggestionsLoading && ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab')) {
      event.preventDefault()
      emit('suggestAccept')
      return
    }
  }
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    send()
  }
}

function setCaret(position: number) {
  const el = textarea.value
  if (!el) return
  el.focus()
  el.setSelectionRange(position, position)
}

/** Back to the draft after a card the user answered goes away. Touch would raise the keyboard. */
function focus() {
  if (matchMedia('(pointer: fine)').matches) textarea.value?.focus({ preventScroll: true })
}

defineExpose({ setCaret, focus })

function send() {
  if (!canSend.value) return
  emit('submit')
}

function onPicked(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (files.length) emit('addFiles', files)
}

function onPaste(event: ClipboardEvent) {
  if (!canAddFiles.value) return
  const files = Array.from(event.clipboardData?.files ?? [])
  if (!files.length) return
  // A clipboard that also carries words keeps the words: only a file-only clip is consumed.
  if (!event.clipboardData?.getData('text/plain')) event.preventDefault()
  emit('addFiles', files)
}

function onDragOver(event: DragEvent) {
  if (!event.dataTransfer?.types.includes('Files')) return
  // Consume the drop even when attachments are off: the default action would navigate the
  // PWA to the file and lose the conversation.
  event.preventDefault()
  if (canAddFiles.value) dragging.value = true
}

function onDragEnter(event: DragEvent) {
  if (!canAddFiles.value || !event.dataTransfer?.types.includes('Files')) return
  dragDepth++
  dragging.value = true
}

function onDragLeave() {
  dragDepth = Math.max(0, dragDepth - 1)
  if (!dragDepth) dragging.value = false
}

function onDrop(event: DragEvent) {
  dragDepth = 0
  dragging.value = false
  if (!event.dataTransfer?.types.includes('Files')) return
  event.preventDefault()
  if (!canAddFiles.value) return
  const files = Array.from(event.dataTransfer.files)
  if (files.length) emit('addFiles', files)
}

function keepFileDrop(event: DragEvent) {
  if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
}

onMounted(() => {
  // On touch, focus opens the keyboard over the conversation that was just opened.
  if (matchMedia('(pointer: fine)').matches) textarea.value?.focus()
  resize()
  // A drop on the transcript must not navigate the PWA to the file.
  window.addEventListener('dragover', keepFileDrop)
  window.addEventListener('drop', keepFileDrop)
})
onBeforeUnmount(() => {
  window.removeEventListener('dragover', keepFileDrop)
  window.removeEventListener('drop', keepFileDrop)
})
</script>

<template>
  <form
    class="chat-lane sticky bottom-0 flex min-h-0 flex-col px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6"
    @submit.prevent="send"
    @dragover="onDragOver"
    @dragenter="onDragEnter"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <div
      class="flex min-h-0 flex-col gap-1.5 rounded-[1.75rem] border bg-(--chat-panel) px-2 py-1.5 transition-colors focus-within:border-(--ui-border-accented)"
      :class="dragging ? 'border-(--ui-primary)' : 'border-(--ui-border)'"
    >
      <div
        v-if="suggestionsOpen || suggestionsLoading"
        id="composer-suggestions"
        ref="suggestionList"
        class="max-h-[min(14rem,calc(var(--app-height)*0.25))] min-h-0 overflow-y-auto border-b border-(--ui-border) pb-1"
        role="listbox"
        aria-label="Completions"
        :aria-busy="suggestionsLoading"
        data-testid="composer-suggestions"
      >
        <button
          v-for="(row, position) in suggestionRows"
          :id="`composer-suggestion-${position}`"
          :key="row.id"
          type="button"
          role="option"
          :disabled="suggestionsLoading"
          :aria-selected="position === suggestionIndex"
          tabindex="-1"
          :data-active="position === suggestionIndex"
          class="flex w-full items-baseline gap-2 rounded-md px-2 py-1.5 text-left"
          :class="position === suggestionIndex ? 'bg-white/10 text-white' : 'text-neutral-300 hover:bg-white/5'"
          @mousedown.prevent
          @click="emit('suggestPick', position)"
        >
          <span class="shrink-0 text-[13px] font-medium">{{ row.label }}</span>
          <span class="min-w-0 flex-1 truncate text-[11px] text-(--chat-muted)">{{ row.meta }}</span>
        </button>
        <p v-if="suggestionsLoading && !suggestionRows.length" class="px-2 py-1.5 text-[11px] text-(--chat-muted)">
          Searching…
        </p>
      </div>

      <!-- Chips stay above the text so the input never jumps when a file is added. -->
      <div v-if="chips.length" class="flex max-h-[calc(var(--app-height)*0.15)] min-h-0 flex-wrap gap-1.5 overflow-y-auto pt-0.5" data-testid="composer-attachments">
        <div
          v-for="item in chips"
          :key="item.id"
          class="flex max-w-full items-center gap-2 rounded-xl border border-(--ui-border) bg-(--ui-bg) py-1 pl-1 pr-1"
        >
          <img
            v-if="item.kind === 'image' && item.previewUrl && !brokenPreviews.has(item.id)"
            :src="item.previewUrl"
            :alt="item.name"
            class="size-8 rounded-lg object-cover"
            @error="brokenPreviews.add(item.id)"
          >
          <UIcon
            v-else
            :name="item.kind === 'image' ? 'i-lucide-image-off' : 'i-lucide-file-text'"
            class="mx-1 size-4 shrink-0 text-neutral-400"
          />
          <div class="min-w-0">
            <p class="max-w-[10rem] truncate text-xs text-neutral-200" :title="item.name">
              {{ item.name }}
            </p>
            <p class="text-[10px] text-(--chat-muted)">
              {{ formatBytes(item.size) }}
            </p>
          </div>
          <button
            type="button"
            class="-my-1 -mr-1 grid size-10 shrink-0 place-items-center rounded-lg text-(--chat-muted) hover:bg-white/10 hover:text-white"
            :aria-label="`Remove ${item.name}`"
            :disabled="locked"
            @click="emit('removeAttachment', item.id)"
          >
            <UIcon name="i-lucide-x" class="size-3" />
          </button>
        </div>
      </div>

      <div class="flex shrink-0 items-end gap-2">
        <input
          ref="fileInput"
          type="file"
          multiple
          class="hidden"
          data-testid="composer-file-input"
          @change="onPicked"
        >
        <UButton
          v-if="canAttach"
          icon="i-lucide-plus"
          color="neutral"
          variant="ghost"
          size="sm"
          :disabled="locked || chips.length >= MAX_ATTACHMENTS"
          aria-label="Attach files"
          class="relative size-8 justify-center rounded-full tap-target"
          @click="fileInput?.click()"
        />
        <textarea
          ref="textarea"
          v-model="modelValue"
          rows="1"
          :readonly="locked"
          :aria-disabled="locked"
          aria-label="Message"
          :placeholder="placeholder ?? 'Message Hermes…'"
          aria-autocomplete="list"
          :aria-expanded="suggestionsOpen || suggestionsLoading"
          :aria-controls="suggestionsOpen || suggestionsLoading ? 'composer-suggestions' : undefined"
          :aria-activedescendant="suggestionsOpen && suggestionRows.length
            ? `composer-suggestion-${suggestionIndex}`
            : undefined"
          class="max-h-[min(200px,calc(var(--app-height)*0.25))] min-h-8 flex-1 resize-none bg-transparent py-1 text-[16px] leading-6 outline-none transition-opacity placeholder:text-neutral-400"
          :class="locked && 'opacity-60'"
          data-testid="composer-input"
          @keyup="onKeyup"
          @click="emitCaret"
          @focus="emitCaret"
          @keydown="onKeydown"
          @input="onInput"
          @paste="onPaste"
        />

        <UButton
          v-if="busy"
          icon="i-lucide-square"
          color="neutral"
          variant="solid"
          size="sm"
          :disabled="locked"
          aria-label="Stop"
          class="relative size-8 justify-center rounded-full tap-target"
          @click="emit('stop')"
        />
        <UButton
          v-if="!busy || commandLine || steering || steeringPending"
          type="submit"
          :icon="sending || awaitingSteer ? undefined : 'i-lucide-arrow-up'"
          color="neutral"
          size="sm"
          square
          :aria-label="awaitingSteer ? 'Waiting for steer confirmation' : steering ? 'Steer' : 'Send'"
          :title="steering ? 'Steer the reply' : undefined"
          class="relative size-8 justify-center rounded-full tap-target bg-white text-black hover:bg-white/90 disabled:bg-white/20 disabled:text-black/50"
          :disabled="!canSend"
        >
          <LoadingIndicator v-if="sending || awaitingSteer" class="size-4" />
        </UButton>
      </div>
    </div>
  </form>
</template>
