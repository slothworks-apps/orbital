import { INVALID_EFFORT, UNKNOWN_MODEL, effortFor, type ApiProvider } from '@orbital/shared/providers';

export interface ChoiceRefusal {
  error: typeof UNKNOWN_MODEL | typeof INVALID_EFFORT;
  message: string;
}

/**
 * Why a provider cannot run on this model or with this effort, or null when
 * it can. A provider that lists no models here, as Claude, takes any model by
 * its name and has no efforts. Without a model it is the provider's own
 * choice, so the effort only has to be one some model of it knows.
 */
export function choiceRefusal(
  { name, models }: Pick<ApiProvider, 'name' | 'models'>, { model, effort }: { model?: string; effort?: string },
): ChoiceRefusal | null {
  const chosen = models?.find(({ id }) => id === model);
  if (models && model !== undefined && !chosen) {
    return { error: UNKNOWN_MODEL, message: `${name} has no model "${model}". It has: ${models.map(({ id }) => id).join(', ')}.` };
  }
  if (effort === undefined) return null;
  const efforts = new Set((chosen ? [chosen] : models ?? []).flatMap((m) => m.efforts.map(({ id }) => id)));
  if (efforts.has(effort)) return null;
  const has = efforts.size > 0 ? `It has: ${[...efforts].join(', ')}.` : 'It has none.';
  return { error: INVALID_EFFORT, message: `${chosen ? chosen.name : name} has no effort "${effort}". ${has}` };
}

/**
 * The effort a session goes on with after its model changed: the one asked
 * for, else what its own is on the new model (`effortFor`). One nobody chose
 * stays the provider's to choose.
 */
export function effortOn(
  { models }: Pick<ApiProvider, 'models'>, model: string, asked: string | undefined, current: string | null,
): string | undefined {
  if (asked !== undefined) return asked;
  if (current === null) return undefined;
  return effortFor(models?.find(({ id }) => id === model), current) ?? undefined;
}
