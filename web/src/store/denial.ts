import { create } from 'zustand'

/**
 * The request just denied, by session id: its composer offers the place for a reason
 * (canvas 84d CODEX · AFTER DENY): a request was denied that takes no words
 * with the answer. What is written then goes as an ordinary message; nothing
 * is owed. The offer ends with the next message, or the next request.
 */
export const useDenial = create<{ asked: Readonly<Record<string, string>> }>(() => ({ asked: {} }))

export function offerReason(sessionId: string, decisionId: string): void {
  useDenial.setState(({ asked }) => ({ asked: { ...asked, [sessionId]: decisionId } }))
}

export function withdrawReason(sessionId: string): void {
  if (!(sessionId in useDenial.getState().asked)) return
  useDenial.setState(({ asked: { [sessionId]: _, ...asked } }) => ({ asked }))
}

export function reasonPlaceholder(providerName: string): string {
  return `Tell ${providerName} why, or what to do instead…`
}
