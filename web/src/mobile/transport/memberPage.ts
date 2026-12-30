import { TRANSCRIPT_PAGE_SIZE } from '../constants'

const MEMBER_MESSAGES = /^\/api\/sessions\/[^/?]+\/crew\/members\/[^/?]+\/messages$/

/**
 * Asks for a crew member's conversation a page at a time. The shared call
 * names no size, and the Mac's own default can outgrow the one relay frame an
 * answer has to fit, which comes back as a refusal and an empty screen.
 */
export function withMemberPage(
  fetch: (input: string, init?: RequestInit) => Promise<Response>,
): (input: string, init?: RequestInit) => Promise<Response> {
  return (input, init) => fetch(MEMBER_MESSAGES.test(input) ? `${input}?limit=${TRANSCRIPT_PAGE_SIZE}` : input, init)
}
