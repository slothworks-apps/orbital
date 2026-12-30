import { DEFAULT_PROVIDER, PROVIDER_UNAVAILABLE, type ApiProvider } from '@orbital/shared/providers';

interface Answer {
  status: number;
  body: unknown;
}

/** What asks the member. */
type Ask = (method: 'GET' | 'POST', path: string, body?: unknown) => Promise<Answer>;

/**
 * Starts a session on another member. One on a provider beside Claude is
 * asked about first: an Orbital from before there were others drops the word
 * for it and starts Claude instead, on the user's work and plan. Such a
 * member is told apart by having no list of providers, and nothing is sent
 * to it.
 */
export async function launchOnMember(ask: Ask, body: unknown): Promise<Answer> {
  const provider = typeof body === 'object' && body !== null ? (body as { provider?: unknown }).provider : undefined;
  const refusal = typeof provider === 'string' ? await refusalToRun(ask, provider) : null;
  return refusal ?? ask('POST', '/api/sessions', body);
}

/** Why the member does not start a session on the provider, or null when it is worth asking it to. */
export async function refusalToRun(ask: Ask, provider: string): Promise<Answer | null> {
  if (provider !== DEFAULT_PROVIDER) {
    const listed = await ask('GET', '/api/providers');
    // Offline, not granted: said as for any other request.
    if (listed.status === 409 || (listed.status === 403 && isNotGranted(listed.body))) return listed;
    const providers = listed.status === 200 ? (listed.body as { providers?: ApiProvider[] } | null)?.providers : undefined;
    const known = Array.isArray(providers) ? providers.find(({ id }) => id === provider) : undefined;
    if (!known) return refused(`That device runs a version of Orbital that cannot start a session on "${provider}". Update it there.`);
    // One it is still asking about is its own to answer for: it waits, and refuses by itself.
    if (known.status !== 'ready' && known.status !== 'checking') {
      return refused(`${known.name} is not available on that device. ${known.message ?? ''}`.trim());
    }
  }
  return null;
}

const refused = (message: string): Answer => ({ status: 422, body: { error: PROVIDER_UNAVAILABLE, message } });

const isNotGranted = (body: unknown): boolean =>
  typeof body === 'object' && body !== null && (body as { error?: unknown }).error === 'not_granted';
