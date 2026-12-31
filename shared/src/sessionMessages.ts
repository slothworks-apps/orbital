/**
 * A message that came to a session from another one, by way of Orbital's own
 * tools (spec 2026-12-29-codex-a-working-session-design § Messages between
 * sessions).
 */

import type { CrewMessagePart } from './crew.js';

/**
 * The session a message came from, on a `user` row as `fromSession`. Orbital
 * keeps it beside the conversation when it delivers the message; nothing in
 * the message's text can set it.
 */
export interface SenderSession {
  id: string;
  /** Its title now, where the device that shows the row knows the session, else as it was when the message was sent. */
  title: string;
  provider: string;
  providerName: string;
  /** Its tag, for the dot, by what every device can draw: tag ids are each device's own. Null without one. */
  tag: SenderTag | null;
  /**
   * The device it runs on, when that is another one than the conversation's.
   * Named by its id: the client that shows the row may be that device.
   */
  machine?: { id: string; name: string };
  /**
   * What sessions of one crew wrote each other, when that is what the message
   * is: one part per sender and matter (spec 2026-12-29-crew-design §
   * Assignments and reports). The row's text says the same for a client that
   * does not know it.
   */
  crew?: CrewMessagePart[];
}

export interface SenderTag {
  name: string;
  hue: number;
}
