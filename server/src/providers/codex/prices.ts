/**
 * What OpenAI asks for each model's tokens through its API: the standard
 * tier of the public price list, in USD per million. A subscription is not
 * billed by it, so what is counted from it is an estimate and is always
 * called one. A model that is not here has no price; a similar name says
 * nothing about one.
 */
export const PRICES_SOURCE = { url: 'https://developers.openai.com/api/docs/pricing', readOn: '2026-12-29' };

/** A request with more input than this, cached included, is billed whole at the `long` rates. */
export const LONG_INPUT_TOKENS = 272_000;

/** Writing to the cache costs this much of the input's price, where Codex says it was done. It keeps for half an hour. */
const CACHE_WRITE = 1.25;

interface Rates {
  input: number;
  cachedInput: number;
  output: number;
}

interface ModelPrice extends Rates {
  long?: Rates;
  /** The list has a price for writing to this model's cache. */
  cacheWrites?: true;
}

const rates = (input: number, cachedInput: number, output: number): Rates => ({ input, cachedInput, output });

const ASTRA: ModelPrice = { ...rates(8, 0.4, 40), long: rates(16, 0.8, 60), cacheWrites: true };
const SOL: ModelPrice = { ...rates(2, 0.1, 10), long: rates(4, 0.2, 15), cacheWrites: true };

const PRICES: Readonly<Record<string, ModelPrice>> = {
  'gpt-6.3-astra': ASTRA,
  'gpt-6.2-astra': ASTRA,
  'gpt-6-astra': { ...rates(10, 1, 50), long: rates(20, 2, 75), cacheWrites: true },
  'gpt-6.2-sol': SOL,
  'gpt-6.1-sol': SOL,
  'gpt-6-sol': { ...rates(2, 0.2, 10), long: rates(4, 0.4, 15), cacheWrites: true },
  'gpt-6.1-terra': { ...rates(1, 0.05, 5), long: rates(2, 0.1, 7.5), cacheWrites: true },
  'gpt-6-luna': { ...rates(0.1, 0.01, 0.5), long: rates(0.2, 0.02, 0.75), cacheWrites: true },
  'gpt-5.6-sol': { ...rates(5, 0.5, 30), long: rates(10, 1, 45), cacheWrites: true },
  'gpt-5.6-terra': { ...rates(2, 0.2, 12), long: rates(4, 0.4, 18), cacheWrites: true },
  'gpt-5.6-luna': { ...rates(0.2, 0.02, 1.2), long: rates(0.4, 0.04, 1.8), cacheWrites: true },
  'gpt-5.5': { ...rates(5, 0.5, 30), long: rates(10, 1, 45) },
  'gpt-5.4': { ...rates(2.5, 0.25, 15), long: rates(5, 0.5, 22.5) },
  'gpt-5.4-mini': rates(0.75, 0.075, 4.5),
  'gpt-5.4-nano': rates(0.2, 0.02, 1.25),
  'gpt-5.3-codex': rates(1.75, 0.175, 14),
  'gpt-5.2': rates(1.75, 0.175, 14),
  'gpt-5.1': rates(1.25, 0.125, 10),
};

const priceOf = (model: string): ModelPrice | null => (Object.hasOwn(PRICES, model) ? PRICES[model] : null);

/** The tokens of one request, each counted once. */
export interface RequestTokens {
  /** Neither read from the cache nor written to it. */
  input: number;
  cachedInput: number;
  cacheWrite: number;
  /** The reasoning included. */
  output: number;
}

/** What one request would cost, or null for a model without a price. */
export function costOfRequest(model: string, { input, cachedInput, cacheWrite, output }: RequestTokens): number | null {
  const price = priceOf(model);
  if (!price) return null;
  const its = price.long && input + cachedInput + cacheWrite > LONG_INPUT_TOKENS ? price.long : price;
  const written = cacheWrite * its.input * (price.cacheWrites ? CACHE_WRITE : 1);
  return (input * its.input + cachedInput * its.cachedInput + written + output * its.output) / 1_000_000;
}

/** The cheapest of `models`, for a small question; null where none has a price. */
export function cheapestOf(models: readonly string[]): string | null {
  const priced = models.flatMap((model) => {
    const price = priceOf(model);
    return price ? [{ model, price: price.input }] : [];
  });
  return priced.sort((a, b) => a.price - b.price)[0]?.model ?? null;
}
