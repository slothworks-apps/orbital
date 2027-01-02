import { sinceWords, stateWords } from '../../lib/standing'
import { useNow } from '../../lib/useNow'
import { openAgent, useStanding } from '../../store/standing'
import { StandingMark } from './parts'

/** The standing agents in the list, a row each (spec 2027-01-02-standing-agents-design § Where the user sees it). */
export function StandingRows() {
  const agents = useStanding((s) => s.agents)
  const openId = useStanding((s) => s.openId)
  const now = useNow(agents.length > 0, 30_000)
  return (
    <ul className="flex flex-col gap-0.5 px-2" aria-label="Standing agents">
      {agents.map((agent) => {
        const { mark, words } = stateWords(agent, now)
        return (
          <li key={agent.id}>
            <button
              type="button"
              aria-current={agent.id === openId ? 'true' : undefined}
              onClick={() => openAgent(agent.id)}
              className={`flex w-full items-center gap-2 rounded-lg border px-2.5 py-[9px] text-left hover:bg-ink-50/5 ${agent.id === openId ? 'border-line/12 bg-line/7' : 'border-transparent'}`}
            >
              <StandingMark mark={mark} />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2">
                  <span className="min-w-0 flex-1 truncate fs-13 font-semibold text-ink-100">{agent.name}</span>
                  <span className={`shrink-0 font-mono fs-10 ${mark === 'working' ? 'text-accent' : 'text-ink-900/80'}`}>{words}</span>
                </span>
                <span className="block truncate font-mono fs-10.5 text-ink-900/65">{sinceWords(agent)}</span>
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}
