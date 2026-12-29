import type { ApiProvider } from '@orbital/shared/providers';

export interface ChoiceRefusal {
  error: 'unknown_model' | 'invalid_effort';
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
    return { error: 'unknown_model', message: `${name} has no model "${model}". It has: ${models.map(({ id }) => id).join(', ')}.` };
  }
  if (effort === undefined) return null;
  const efforts = new Set((chosen ? [chosen] : models ?? []).flatMap((m) => m.efforts.map(({ id }) => id)));
  if (efforts.has(effort)) return null;
  const has = efforts.size > 0 ? `It has: ${[...efforts].join(', ')}.` : 'It has none.';
  return { error: 'invalid_effort', message: `${chosen ? chosen.name : name} has no effort "${effort}". ${has}` };
}

/**
 * The effort a session goes on with after its model changed: the one asked
 * for, else its own while the new model has it, else the new model's default.
 */
export function effortOn(
  { models }: Pick<ApiProvider, 'models'>, model: string, asked: string | undefined, current: string | null,
): string | undefined {
  if (asked !== undefined) return asked;
  const chosen = models?.find(({ id }) => id === model);
  if (!chosen || current === null) return undefined;
  return chosen.efforts.some(({ id }) => id === current) ? current : chosen.defaultEffort ?? undefined;
}
