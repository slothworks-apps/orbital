import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A made-up account behind the real Codex: as much of what it logs in to, and
 * asks about its plan, as a login takes. Codex can be pointed at it by the
 * variables its own tests use, so nothing here is anybody's.
 */

export interface AccountServer {
  origin: string;
  /** Finishes a login the way the browser does after the page. */
  browse(authUrl: string): Promise<void>;
  /** Whose login comes next. */
  as(email: string): void;
  /** Whether the login can still be renewed. */
  renews(yes: boolean): void;
  close(): void;
}

const ACCOUNT = 'account-1';
const USER = 'user-1';
const HOUR_S = 3600;
const LOGIN_LASTS_S = 9 * 24 * HOUR_S;

const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** Of the form Codex reads the account from, signed by nobody. */
function madeUpToken(email: string): string {
  const now = Math.floor(Date.now() / 1000);
  const auth = { chatgpt_plan_type: 'plus', chatgpt_account_id: ACCOUNT, chatgpt_user_id: USER, user_id: USER };
  const claims = {
    email, sub: USER, iat: now, exp: now + LOGIN_LASTS_S,
    'https://api.openai.com/auth': auth, 'https://api.openai.com/profile': { email },
  };
  return `${part({ alg: 'RS256', typ: 'JWT' })}.${part(claims)}.${part({})}`;
}

const WORKSPACE = {
  id: ACCOUNT, account_id: ACCOUNT, account_user_id: USER, name: 'Personal', plan_type: 'plus', structure: 'personal',
  profile_picture_url: null, workspace_backend_origin: 'https://chatgpt.com', account_routing_override: 'NO_CONSTRAINT',
  is_deactivated: false, is_fedramp_compliant_workspace: false, can_access_with_session: true, sso_connection_name: null, created_at: null,
};

export async function startAccount(): Promise<AccountServer> {
  let email = 'someone@example.com';
  let renewing = true;
  let codeAsked = 0;
  const answers: Record<string, (body: string) => [status: number, answer: object]> = {
    '/oauth/token': (body) => (body.includes('refresh_token') && !renewing
      ? [401, { error: { code: 'refresh_token_expired', message: 'Your refresh token has expired' } }]
      : [200, { id_token: madeUpToken(email), access_token: madeUpToken(email), refresh_token: 'made-up', expires_in: LOGIN_LASTS_S }]),
    '/oauth/revoke': () => [200, {}],
    '/backend-api/wham/accounts/check': () => [200, { accounts: [WORKSPACE], default_account_id: ACCOUNT, account_ordering: [ACCOUNT] }],
    '/backend-api/wham/usage': () => {
      const window = (used_percent: number, hours: number, left: number) => ({
        used_percent, limit_window_seconds: hours * HOUR_S, reset_after_seconds: left * HOUR_S, reset_at: Math.floor(Date.now() / 1000) + left * HOUR_S,
      });
      return [200, {
        plan_type: 'plus', user_id: USER, account_id: ACCOUNT, email, credits: { has_credits: false, unlimited: false, balance: '0' },
        rate_limit: { allowed: true, limit_reached: false, primary_window: window(42, 5, 2), secondary_window: window(7, 7 * 24, 50) },
      }];
    },
    '/api/accounts/deviceauth/usercode': () => [200, { device_auth_id: 'device', user_code: 'ABCD-1234', interval: '1' }],
    '/api/accounts/deviceauth/token': () => {
      codeAsked += 1;
      return codeAsked === 1 ? [403, {}] : [200, { authorization_code: 'code', code_challenge: 'x', code_verifier: 'y' }];
    },
  };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const [status, answer] = answers[req.url!.split('?')[0]]?.(body) ?? [404, {}];
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
    });
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    browse: async (authUrl) => {
      const page = new URL(authUrl);
      const back = new URL(page.searchParams.get('redirect_uri')!);
      back.search = new URLSearchParams({ code: 'code', state: page.searchParams.get('state')! }).toString();
      await fetch(back);
    },
    as: (next) => { email = next; },
    renews: (yes) => { renewing = yes; },
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** What points Codex at it. */
export const accountEnv = (origin: string) => ({
  CODEX_APP_SERVER_LOGIN_ISSUER: origin, CODEX_APP_SERVER_CHATGPT_BASE_URL: `${origin}/backend-api`,
  CODEX_REFRESH_TOKEN_URL_OVERRIDE: `${origin}/oauth/token`,
});
