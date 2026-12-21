/**
 * The one thing the relay says to a phone that is not connected: a generic
 * push, through Firebase Cloud Messaging, that a session needs input without
 * saying which (spec 2026-09-30-mobile-remote-design § 5).
 */
import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { FLAG_ALERT } from '@orbital/shared/remote/frame';
import { ARMED_ALERT_CHANNEL_ID } from '@orbital/shared/remote/push';
import { log, short } from './log.js';
import type { RelayStore } from './store.js';
import type { WakeHook } from './ws.js';

/**
 * The wake token, as hex, and nothing else: no device name crosses the relay
 * or the push services (spec 2026-10-08-relay-knows-no-names-design). The
 * token is the Mac's per-session HMAC, which the relay cannot read; as the
 * notification's tag it makes a later push for the same session replace the
 * earlier one (spec 2026-10-15-the-phone-is-quiet-while-you-are-at-the-mac-design § 3).
 */
export type PushPayload = {
  tag: string;
  /**
   * The wake carried `FLAG_ALERT`: an alert the user armed, pushed on its own
   * channel with the system sound. Absent on an ordinary wake.
   */
  alert?: boolean;
};

export interface PushSender {
  send(token: string, payload: PushPayload): Promise<void>;
}

export class LogPushSender implements PushSender {
  send(token: string, payload: PushPayload): Promise<void> {
    log(`push not sent (no FCM configured) to ${short(token)}, tag ${short(payload.tag)}${payload.alert ? ', alert' : ''}`);
    return Promise.resolve();
  }
}

/**
 * A phone pairs with one Mac, so the title names none: it would tell the user
 * nothing, and tell FCM and APNs a name. The body is one fixed line true for
 * every wake — a session waiting on the user, one that finished its turn,
 * stopped or failed — since the relay cannot read which it was (ADR
 * a-finished-turn-is-done-not-needs-input).
 */
export const PUSH_TEXT = { title: 'Orbital', body: 'A session has an update' } as const;

/**
 * The line of an armed alert: as generic as `PUSH_TEXT`, since the relay
 * knows only that the user asked to be called, not for what.
 */
export const ALERT_PUSH_TEXT = { title: 'Orbital', body: 'A session you asked about has an update' } as const;

/**
 * An alert's notification tag and APNs collapse id: the wake token behind
 * this prefix, so an alert and an ordinary push for the same session never
 * replace one another, while a second alert for that session still replaces
 * the first. The token in `data` stays bare, for the phone's tap.
 */
const ALERT_TAG_PREFIX = 'alert-';

export function wakeHook(store: RelayStore, sender: PushSender): WakeHook {
  return async (_from, to, wake, flags) => {
    let token: string | null = null;
    const tag = Buffer.from(wake).toString('hex');
    try {
      const phone = await store.device(to);
      if (!phone?.pushToken) return;
      token = phone.pushToken;
      const alert = (flags & FLAG_ALERT) !== 0;
      await sender.send(token, alert ? { tag, alert } : { tag });
      log(`push sent to ${short(token)}, tag ${short(tag)}${alert ? ', alert' : ''}`);
    } catch (err) {
      log(`push failed to ${token ? short(token) : '?'}, tag ${short(tag)}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
}

export type ServiceAccount = {
  project_id: string; client_email: string; private_key: string; token_uri: string;
};

export function loadServiceAccount(path: string): ServiceAccount {
  return JSON.parse(readFileSync(path, 'utf8')) as ServiceAccount;
}

const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

export class FcmPushSender implements PushSender {
  private bearer: { token: string; expiresAt: number } | null = null;

  constructor(
    private readonly account: ServiceAccount,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  async send(token: string, payload: PushPayload): Promise<void> {
    const message = JSON.stringify({ message: fcmMessage(token, payload) });
    const res = await this.post(message);
    if (res.ok) return;
    if (res.status !== 401 && res.status !== 403) throw new Error(`fcm ${res.status}`);
    // The bearer was rejected: drop it, get a fresh one, and resend exactly once.
    this.bearer = null;
    const retry = await this.post(message);
    if (!retry.ok) throw new Error(`fcm ${retry.status}`);
  }

  private async post(message: string): Promise<Response> {
    return this.fetchImpl(
      `https://fcm.googleapis.com/v1/projects/${this.account.project_id}/messages:send`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${await this.accessToken()}`, 'content-type': 'application/json' },
        body: message,
      },
    );
  }

  private async accessToken(): Promise<string> {
    const now = this.now();
    if (this.bearer && this.bearer.expiresAt > now + 60_000) return this.bearer.token;
    const iat = Math.floor(now / 1000);
    const header = b64(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = b64(JSON.stringify({
      iss: this.account.client_email, scope: FCM_SCOPE, aud: this.account.token_uri, iat, exp: iat + 3600,
    }));
    const signer = createSign('RSA-SHA256');
    signer.update(`${header}.${claims}`);
    const jwt = `${header}.${claims}.${signer.sign(this.account.private_key, 'base64url')}`;
    const res = await this.fetchImpl(this.account.token_uri, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${jwt}`,
    });
    if (!res.ok) {
      // Never cache a bearer that came from a failed exchange.
      this.bearer = null;
      throw new Error(`oauth ${res.status}`);
    }
    const json = (await res.json()) as { access_token: string; expires_in: number };
    this.bearer = { token: json.access_token, expiresAt: now + json.expires_in * 1000 };
    return json.access_token;
  }
}

/**
 * One push as FCM takes it. An alert gets its own `collapse_key` too: FCM
 * keeps only the newest message of a key for a phone it cannot reach, and an
 * ordinary push sent after the alert would otherwise take the alert's place
 * and arrive silent.
 */
export function fcmMessage(token: string, payload: PushPayload) {
  // The same token again, where a tap can read it: the phone asks its Mac which session it was.
  const data = { tag: payload.tag };
  if (payload.alert) {
    const tag = ALERT_TAG_PREFIX + payload.tag;
    return {
      token,
      notification: ALERT_PUSH_TEXT,
      data,
      android: { collapse_key: 'armed-alert', priority: 'high', notification: { channel_id: ARMED_ALERT_CHANNEL_ID, tag } },
      // The system sound: an armed alert is the one push that is heard (ADR an-armed-alert-may-be-loud).
      apns: { headers: { 'apns-collapse-id': tag }, payload: { aps: { sound: 'default' } } },
    };
  }
  return {
    token,
    notification: PUSH_TEXT,
    data,
    android: { collapse_key: 'needs-input', priority: 'high', notification: { channel_id: 'needs_input', tag: payload.tag } },
    apns: { headers: { 'apns-collapse-id': payload.tag } },
  };
}

function b64(text: string): string {
  return Buffer.from(text).toString('base64url');
}
