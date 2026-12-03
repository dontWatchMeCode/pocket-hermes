/** The icons a chat can wear. Literal names, so the icon bundle and Tailwind see them. */
export const CHAT_ICONS = [
  'i-lucide-message-circle',
  'i-lucide-code',
  'i-lucide-terminal',
  'i-lucide-bug',
  'i-lucide-server',
  'i-lucide-globe',
  'i-lucide-book-open',
  'i-lucide-graduation-cap',
  'i-lucide-lightbulb',
  'i-lucide-pen-line',
  'i-lucide-briefcase',
  'i-lucide-calculator',
  'i-lucide-calendar',
  'i-lucide-image',
  'i-lucide-music',
  'i-lucide-gamepad-2',
  'i-lucide-heart',
  'i-lucide-star',
  'i-lucide-rocket',
  'i-lucide-wrench',
  'i-lucide-flask-conical',
  'i-lucide-shopping-cart',
  'i-lucide-plane',
  'i-lucide-house'
] as const

/** Swatch, tinted circle and icon color per choice; full class strings for Tailwind. */
export const CHAT_COLORS = {
  neutral: { swatch: 'bg-neutral-400', circle: 'bg-white/8', icon: 'text-(--chat-muted)' },
  red: { swatch: 'bg-red-500', circle: 'bg-red-500/15', icon: 'text-red-400' },
  orange: { swatch: 'bg-orange-500', circle: 'bg-orange-500/15', icon: 'text-orange-400' },
  amber: { swatch: 'bg-amber-500', circle: 'bg-amber-500/15', icon: 'text-amber-400' },
  green: { swatch: 'bg-green-500', circle: 'bg-green-500/15', icon: 'text-green-400' },
  teal: { swatch: 'bg-teal-500', circle: 'bg-teal-500/15', icon: 'text-teal-400' },
  sky: { swatch: 'bg-sky-500', circle: 'bg-sky-500/15', icon: 'text-sky-400' },
  blue: { swatch: 'bg-blue-500', circle: 'bg-blue-500/15', icon: 'text-blue-400' },
  violet: { swatch: 'bg-violet-500', circle: 'bg-violet-500/15', icon: 'text-violet-400' },
  pink: { swatch: 'bg-pink-500', circle: 'bg-pink-500/15', icon: 'text-pink-400' }
} as const

export type ChatIcon = typeof CHAT_ICONS[number]
export type ChatColor = keyof typeof CHAT_COLORS
export interface ChatStyle { icon: ChatIcon, color: ChatColor }

export const DEFAULT_CHAT_STYLE: ChatStyle = { icon: 'i-lucide-message-circle', color: 'neutral' }
export const MAX_CHAT_STYLES = 2000

export function isChatIcon(value: unknown): value is ChatIcon {
  return (CHAT_ICONS as readonly unknown[]).includes(value)
}

export function isChatColor(value: unknown): value is ChatColor {
  return typeof value === 'string' && Object.hasOwn(CHAT_COLORS, value)
}

/** A stored entry, or null when it is unknown or just the default (nothing to keep). */
export function chatStyle(value: unknown): ChatStyle | null {
  const { icon, color } = (value ?? {}) as { icon?: unknown, color?: unknown }
  if (!isChatIcon(icon) || !isChatColor(color)) return null
  if (icon === DEFAULT_CHAT_STYLE.icon && color === DEFAULT_CHAT_STYLE.color) return null
  return { icon, color }
}
