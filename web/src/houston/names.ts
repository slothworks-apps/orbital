import { useMemo } from 'react'
import type { HoustonMachine, HoustonStep } from '@orbital/shared/houston'
import { modelByAnyId, modelChipLabel } from '../lib/models'
import type { ApiSession, OrbitalModel, Tag } from '../lib/types'
import { useOrbital } from '../store/store'
import { folderName } from '../lib/relocation'
import { houstonPlatform } from './platform'
import type { Names } from './words'

/** A new session's device, said only where there is another it could be on. */
function device(machine: HoustonMachine | undefined): string | null {
  if (!machine) return null
  const devices = houstonPlatform().devices()
  return devices.length === 1 && devices[0].machine?.id === machine.id ? null : machine.name
}

/** The names a line needs, from what the app holds now and the steps of the same command. */
function namesOf(held: { tags: Tag[]; models: OrbitalModel[]; sessions: Record<string, ApiSession> }, steps: readonly HoustonStep[]): Names {
  const stepOf = (id: string) => steps.find((step) => step.id === id)
  return {
    tag: (id) => held.tags.find((tag) => tag.id === id)?.name ?? 'a tag that is gone',
    model: (value) => {
      const model = modelByAnyId(value, held.models)
      return model ? modelChipLabel(model) : value
    },
    device,
    title: (id) => held.sessions[id]?.title || null,
    startedIn: (id) => {
      const step = stepOf(id)
      return step?.op === 'start_session' ? folderName(step.cwd) : null
    },
    tagMade: (id) => {
      const step = stepOf(id)
      return step?.op === 'create_tag' ? step.name : null
    },
  }
}

export function currentNames(steps: readonly HoustonStep[]): Names {
  return namesOf(useOrbital.getState(), steps)
}

export function useNames(steps: readonly HoustonStep[]): Names {
  const tags = useOrbital((s) => s.tags)
  const models = useOrbital((s) => s.models)
  const sessions = useOrbital((s) => s.sessions)
  return useMemo(() => namesOf({ tags, models, sessions }, steps), [tags, models, sessions, steps])
}
