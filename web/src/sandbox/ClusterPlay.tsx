import { GALAXIES_ENABLED_KEY } from '@orbital/shared/galaxies'
import { useEffect, useState } from 'react'
import { configureApi } from '../lib/api'
import { OWN_PLACES_KEY } from '../lib/experimental'
import type { ApiSession } from '../lib/types'
import { useOrbital } from '../store/store'
import { Button } from '../ui/Button'

/**
 * `/sandbox/cluster/play`: the map of `/sandbox/cluster` with things
 * happening on it, to try by hand how it behaves — sessions changing state,
 * starting agents, coming and going — and with grouping and the trash
 * answered by a server that is only this page. Only the
 * planets' places are kept, as in the app.
 */

export const PLAY_SETTINGS = { [GALAXIES_ENABLED_KEY]: 'true', [OWN_PLACES_KEY]: 'true' }

const sessions = () => Object.values(useOrbital.getState().sessions)

function patch(ids: readonly string[], over: Partial<ApiSession>): void {
  useOrbital.setState((s) => ({
    sessions: { ...s.sessions, ...Object.fromEntries(ids.filter((id) => s.sessions[id]).map((id) => [id, { ...s.sessions[id], ...over }])) },
  }))
}

/** Answers what a drag on the map asks the server for. */
export function installPlayServer(): void {
  let made = 0
  configureApi({
    fetch: (input, init) => {
      const path = new URL(String(input), window.location.origin).pathname.split('/').slice(2).map(decodeURIComponent)
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {}
      let answer: unknown = { ok: true }
      if (path[0] === 'galaxies' && method === 'POST' && path.length === 1) {
        const galaxy = { id: `group-${(made += 1)}`, name: `Group ${made}` }
        patch(body.sessionIds, { galaxy })
        answer = galaxy
      } else if (path[0] === 'galaxies') {
        const members = sessions().filter((s) => s.galaxy?.id === path[1])
        if (path[2] === 'sessions') patch(body.sessionIds, { galaxy: members[0]?.galaxy })
        else if (method === 'PATCH') patch(members.map((s) => s.id), { galaxy: { id: path[1], name: body.name } })
        else patch(members.map((s) => s.id), { galaxy: null, ...(path[2] === 'end' ? { status: 'ended', pinnedAt: null } : {}) })
      } else if (path[2] === 'galaxy') patch([path[1]], { galaxy: null })
      return Promise.resolve(new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } }))
    },
  })
}

type Make = (id: string, tag: number, status: ApiSession['status'], title: string) => ApiSession

const pick = <T,>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)]
const STATES: Array<Partial<ApiSession>> = [
  { status: 'working', pendingDecision: null },
  { status: 'needs_input', pendingDecision: null },
  { status: 'needs_input', pendingDecision: { kind: 'permission' } as unknown as ApiSession['pendingDecision'] },
  { status: 'idle', pendingDecision: null },
]
const TITLES = ['Trim the cold start', 'Fix the flaky upload test', 'Docs pass', 'Rework the settings search', 'Dark icons']
const LIVE_EVERY_MS = 2500

export function PlayPanel({ make }: { make: Make }) {
  const [live, setLive] = useState(false)

  const current = () => sessions().filter((s) => s.status !== 'ended')
  const change = () => {
    const s = pick(current())
    if (s) patch([s.id], pick(STATES))
  }
  const agents = () => {
    const s = pick(current())
    if (!s) return
    const running = s.subagents.length > 0
    patch([s.id], {
      status: 'working',
      pendingDecision: null,
      awaitingSubagents: !running,
      subagents: running ? [] : Array.from({ length: 1 + Math.floor(Math.random() * 4) }, (_, i) => ({ id: `${s.id}-${Date.now()}-${i}`, name: 'agent', state: 'working' as const, startedAt: Date.now() })),
    })
  }
  const add = (tag: number) => {
    const s = make(Math.random().toString(16).slice(2, 10), tag, 'working', pick(TITLES))
    useOrbital.setState((state) => ({
      sessions: { ...state.sessions, [s.id]: s },
      order: [...state.order, s.id],
      tags: state.tags.some((t) => t.id === tag) ? state.tags : [...state.tags, { id: tag, name: `tag ${tag}`, hue: (tag * 70) % 360, is_default: 0 }],
    }))
  }
  const end = () => {
    const s = pick(current())
    if (s) patch([s.id], { status: 'ended', pinnedAt: null })
  }

  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => (Math.random() < 0.3 ? agents() : change()), LIVE_EVERY_MS)
    return () => clearInterval(timer)
  }, [live])

  return (
    <div className="absolute top-4 left-4 z-10 flex flex-col items-start gap-2">
      <Button onClick={change}>Change a state</Button>
      <Button onClick={agents}>Agents start / end</Button>
      <Button onClick={() => add(pick([1, 2]))}>New session</Button>
      <Button onClick={() => add(Math.max(...useOrbital.getState().tags.map((t) => t.id)) + 1)}>New tag</Button>
      <Button onClick={end}>End a session</Button>
      <Button onClick={() => setLive(!live)}>{live ? 'Stop the traffic' : 'Steady traffic'}</Button>
    </div>
  )
}
