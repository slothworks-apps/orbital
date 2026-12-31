import { useEffect, useState } from 'react'
import type { CrewAgentFile } from '@orbital/shared/crew'
import { api } from '../../lib/api'
import { reportError } from '../../lib/errors'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { agentFolder } from './logic'

/** `Feature - Crew` 86f A ROLE FROM AN AGENT FILE. `cwd` is the template's project; without one only the user's own files are offered. */
export function AgentFileDialog({ open, cwd, onPick, onClose }: {
  open: boolean
  cwd: string | undefined
  onPick: (agent: CrewAgentFile) => void
  onClose: () => void
}) {
  const [agents, setAgents] = useState<CrewAgentFile[] | null>(null)
  const [picked, setPicked] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    let live = true
    setAgents(null)
    api
      .crewAgents(cwd)
      .then((list) => {
        if (!live) return
        setAgents(list)
        setPicked(list[0]?.path ?? null)
      })
      .catch((err: unknown) => {
        if (!live) return
        setAgents([])
        reportError(err, 'Could not read the agent files')
      })
    return () => {
      live = false
    }
  }, [open, cwd])

  const agent = agents?.find((a) => a.path === picked)
  return (
    <Dialog open={open} title="Role from an agent file" onClose={onClose}>
      <div className="flex flex-col gap-3">
        {agents?.length === 0 ? (
          <p className="fs-12.5 leading-[1.55] text-pretty text-ink-600/85">
            There are no agent files in ~/.claude/agents{cwd ? ' or in this project’s .claude/agents' : ''}.
          </p>
        ) : (
          <>
            <div role="radiogroup" aria-label="Agent files" className="flex max-h-[340px] flex-col gap-3 overflow-y-auto [scrollbar-width:thin]">
              {agents?.map((a) => (
                <button
                  key={a.path}
                  type="button"
                  role="radio"
                  aria-checked={a.path === picked}
                  title={a.path}
                  onClick={() => setPicked(a.path)}
                  className={`rounded-[9px] border px-3 py-2.5 text-left ${a.path === picked ? 'border-accent/70 bg-accent/8' : 'border-line/14 bg-space/40 hover:border-line/26'}`}
                >
                  <span className="flex items-baseline gap-3 fs-13 font-semibold text-ink-100">
                    <span className="min-w-0 flex-1 truncate">{a.name}</span>
                    <span className="max-w-[60%] flex-none truncate font-mono fs-10.5 font-normal text-ink-900/60">{agentFolder(a)}</span>
                  </span>
                  {a.description && <span className="mt-[3px] line-clamp-2 fs-12 text-ink-900/85">{a.description}</span>}
                </button>
              ))}
            </div>
            <p className="fs-12.5 leading-[1.55] text-pretty text-ink-600/85">
              Name, instructions and model are copied into the role. Later changes to the file don’t reach it, and the role
              doesn’t change the file.
            </p>
          </>
        )}
        <div className="flex gap-2">
          {agents?.length !== 0 && (
            <Button variant="lit" size="answer" disabled={!agent} onClick={() => agent && onPick(agent)}>Copy into a role</Button>
          )}
          <Button variant="outline" size="answer" onClick={onClose}>{agents?.length === 0 ? 'Close' : 'Cancel'}</Button>
        </div>
      </div>
    </Dialog>
  )
}
