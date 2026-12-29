import { loginPage } from '../../mcp/login.js';
import type { AccountLimits, AccountLogin, AccountState, DriverAccount, LoginOutcome } from '../types.js';
import { limitWindows } from './limits.js';
import { connect, greet, letGo, whileStarting, type StartAppServer } from './process.js';
import { record, type Json } from './protocol.js';
import type { RpcClient } from './rpc.js';

/**
 * The account Codex works with. Codex logs in, keeps the tokens and renews
 * them; Orbital starts that, opens the page, and hears whose account it is.
 * It never reads Codex's `auth.json`, and nothing here answers with a token
 * (spec 2026-12-29-codex-history-and-account-design § Login).
 */

/** A login nobody finishes is given up, as Codex gives up a code of its own accord. */
export const LOGIN_TIMEOUT_MS = 15 * 60_000;

const CANCELLED = 'Cancelled. Nothing was changed.';
const TIMED_OUT = 'The login timed out. Try again.';

/** Codex's words for the plans that are more than one word, or none for a person. */
const PLANS: Record<string, string | null> = {
  unknown: null, prolite: 'Pro Lite', promax: 'Pro Max', edu: 'Edu', edu_plus: 'Edu Plus', edu_pro: 'Edu Pro',
  self_serve_business_prolite: 'Business', self_serve_business_usage_based: 'Business', ent26: 'Enterprise',
  hc_consumption: 'Enterprise', enterprise_cbp_automation: 'Enterprise', enterprise_cbp_usage_based: 'Enterprise',
};

/** `ChatGPT Plus`; null for a plan Codex does not know either. */
export function planName(plan: unknown): string | null {
  if (typeof plan !== 'string' || plan === '') return null;
  const name = Object.hasOwn(PLANS, plan) ? PLANS[plan] : plan.split('_').map((word) => word[0]?.toUpperCase() + word.slice(1)).join(' ');
  return name === null ? null : `ChatGPT ${name}`;
}

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

function accountIn(answer: unknown): AccountState & { limited: boolean } {
  const it = record(answer);
  const account = record(it?.account);
  const isPlan = account?.type === 'chatgpt';
  return {
    loggedIn: account !== null, needed: it?.requiresOpenaiAuth === true, email: text(account?.email),
    plan: isPlan ? planName(account.planType) : account?.type === 'apiKey' ? 'API key' : null,
    organization: text(account?.workspaceName), limited: isPlan,
  };
}

export const readAccount = async (rpc: RpcClient) => accountIn(await rpc.call('account/read', { refreshToken: false }));

const stateOf = ({ limited: _limited, ...state }: Awaited<ReturnType<typeof readAccount>>): AccountState => state;

export interface AccountsDeps {
  ask<T>(claudeDirId: number | undefined, question: (rpc: RpcClient) => Promise<T>): Promise<T>;
  appServer(claudeDirId?: number): StartAppServer;
  homeOf(claudeDirId?: number): string;
  /** The account is another one now, or none: whoever read the old one starts anew. */
  changed(claudeDirId?: number): void;
}

export class Accounts implements DriverAccount {
  /** The login that runs in each Codex directory. */
  private readonly running = new Map<string, AccountLogin>();

  /** How many times the account of each Codex directory began or ended to be another. */
  private readonly switches = new Map<string, number>();

  constructor(private readonly deps: AccountsDeps) {}

  private switching(claudeDirId?: number): void {
    const home = this.deps.homeOf(claudeDirId);
    this.switches.set(home, (this.switches.get(home) ?? 0) + 1);
  }

  private changed(claudeDirId?: number): void {
    this.switching(claudeDirId);
    this.deps.changed(claudeDirId);
  }

  read(claudeDirId?: number): Promise<AccountState> {
    return this.deps.ask(claudeDirId, async (rpc) => stateOf(await readAccount(rpc)));
  }

  /** On a process of its own: it waits for the browser itself, and is gone with the login. */
  async login({ claudeDirId, elsewhere = false }: { claudeDirId?: number; elsewhere?: boolean } = {}): Promise<AccountLogin> {
    const home = this.deps.homeOf(claudeDirId);
    this.running.get(home)?.cancel();
    let settle: (outcome: LoginOutcome) => void = () => {};
    const done = new Promise<LoginOutcome>((resolve) => { settle = resolve; });
    let loginId: string | null = null;
    // It can be over before the answer that names it was read.
    const heard = new Map<unknown, Json>();
    const finish = (said: Json) => {
      if (said.success !== true) settle({ ok: false, error: text(said.error) ?? 'The login did not finish.' });
      else void readAccount(rpc).then((account) => settle({ ok: true, account: stateOf(account) }), (error: Error) => settle({ ok: false, error: error.message }));
    };
    const { rpc, server } = connect(this.deps.appServer(claudeDirId), {
      notification: (method, params) => {
        const said = record(params);
        if (method !== 'account/login/completed' || !said) return;
        if (loginId !== null && said.loginId === loginId) finish(said);
        else heard.set(said.loginId, said);
      },
      request: () => null,
    });
    void server.exited.then(({ why }) => settle({ ok: false, error: why }));
    const late = setTimeout(() => settle({ ok: false, error: TIMED_OUT }), LOGIN_TIMEOUT_MS);
    late.unref();
    void done.then((outcome) => {
      clearTimeout(late);
      letGo(server);
      if (this.running.get(home) === login) this.running.delete(home);
      if (outcome.ok) this.changed(claudeDirId);
    });
    const login: AccountLogin = { url: '', code: null, done, cancel: () => settle({ ok: false, error: CANCELLED }) };
    this.running.set(home, login);
    try {
      await greet(rpc);
      const answer = record(await whileStarting('the login', rpc.call('account/login/start', { type: elsewhere ? 'chatgptDeviceCode' : 'chatgpt' })));
      const url = loginPage(answer?.authUrl ?? answer?.verificationUrl);
      if (url === null || typeof answer?.loginId !== 'string') throw new Error('Codex answered with no page to log in at.');
      login.url = url;
      login.code = text(answer.userCode);
      loginId = answer.loginId;
      const already = heard.get(loginId);
      if (already) finish(already);
      return login;
    } catch (error) {
      const why = error instanceof Error ? error : new Error(String(error));
      settle({ ok: false, error: why.message });
      throw why;
    }
  }

  async logout(claudeDirId?: number): Promise<void> {
    this.switching(claudeDirId);
    await this.deps.ask(claudeDirId, (rpc) => rpc.call('account/logout', undefined));
    this.changed(claudeDirId);
  }

  async limits(claudeDirId?: number): Promise<AccountLimits> {
    const home = this.deps.homeOf(claudeDirId);
    const before = this.switches.get(home);
    try {
      return await this.deps.ask(claudeDirId, async (rpc) => {
        const { limited, plan } = await readAccount(rpc);
        return limited
          ? { tracked: true, plan, windows: limitWindows(await rpc.call('account/rateLimits/read', {})) }
          : { tracked: false, plan, windows: [] };
      });
    } catch (error) {
      // Asked of an account that was logged out meanwhile, Codex fails. The one there is now has the answer.
      if (this.switches.get(home) === before) throw error;
      return this.limits(claudeDirId);
    }
  }

  /** The server closes: no login outlives it. */
  dispose(): void {
    for (const login of [...this.running.values()]) login.cancel();
  }
}
