import type { ChatMessage } from './types'

/** The transcript of a session whose conversation the provider could not hand over: its sentence comes first, and what was said since stays below. */
export function withUnreadableHistory(messages: ChatMessage[], sentence: string | undefined): ChatMessage[] {
  if (!sentence) return messages
  return [{ id: 'history-unavailable', role: 'notice', text: sentence, notice: { level: 'notice' } }, ...messages]
}
