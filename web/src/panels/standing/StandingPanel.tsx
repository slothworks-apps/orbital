import { useState, type ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { checkDraft, type StandingDraft, type StandingResult, type StandingRound, type StandingView } from '@orbital/shared/standing'
import { useShallow } from 'zustand/react/shallow'
import { stampTime } from '../../lib/format'
import { draftRows, sinceWords, stateWords } from '../../lib/standing'
import { useNow } from '../../lib/useNow'
import { useMemberMessages } from '../../store/crew'
import {
  changeAgent, closeAgent, deleteAgent, loadOlderRounds, openRound, pauseAgent, resultSeen, runAgent, useStanding,
} from '../../store/standing'
import { useOrbital } from '../../store/store'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { MenuButton } from '../../ui/Menu'
import { Panel } from '../../ui/Panel'
import { useEscapeLayer } from '../../ui/escapeLayer'
import { CloseGlyph } from '../../ui/UtilityButton'
import { HeadButton, Kicker } from '../harness/parts'
import { Code, Pre } from '../MessageView'
import { TranscriptView } from '../TranscriptView'
import { Mission, Row, StandingMark, useDraftNames } from './parts'
import { StandingEditor } from './StandingEditor'

const PAD = 'px-5'

/** The body of a result, as its agent wrote it. */
function Written({ text }: { text: string }) {
  return (
    <div data-selectable className="flex flex-col gap-2 fs-12.5 leading-[1.55] text-pretty text-ink-300 [overflow-wrap:anywhere] [&_a]:text-sky [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ code: Code, pre: Pre, a: ({ children, href }) => <a href={href} target="_blank" rel="noreferrer">{children}</a> }}>{text}</ReactMarkdown>
    </div>
  )
}

function Result({ result, open }: { result: StandingResult; open: boolean }) {
  return (
    <li className="flex flex-col gap-2 rounded-[10px] border border-line/14 bg-space/45 px-3.5 py-3">
      <div className="fs-13 leading-[1.4] font-semibold text-pretty text-ink-100">{result.title}</div>
      {result.text && <Written text={result.text} />}
      {(result.url || open) && (
        <div className="flex items-center gap-2">
          {result.url && (
            <a href={result.url} target="_blank" rel="noreferrer" title={result.url} className="inline-flex h-[30px] items-center rounded-lg border border-line/30 bg-line/14 px-3.5 fs-12.5 font-semibold text-ink-100 no-underline hover:bg-line/20">Open</a>
          )}
          {open && <Button variant="outline" size="answer" onClick={() => void resultSeen(result.id)}>Done</Button>}
        </div>
      )}
    </li>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className={`${PAD} pt-4`}>
      <h3 className="pb-2 font-mono fs-10 tracking-[0.16em] text-ink-900/80">{title}</h3>
      {children}
    </section>
  )
}

/** A part most visits do not need, behind its heading. */
function Folded({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <section className={`${PAD} pt-4`}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="font-mono fs-10 tracking-[0.16em] text-ink-900/80 hover:text-ink-100">
        {title} <span aria-hidden>{open ? '▾' : '▸'}</span>
      </button>
      {open && <div className="pt-2">{children}</div>}
    </section>
  )
}

function RoundRow({ round }: { round: StandingView['rounds'][number] }) {
  const { results } = round
  const said = round.end === null ? 'at work' : results.length > 0 ? results.map((r) => r.title).join(' · ') : round.words || 'nothing new'
  return (
    <li>
      <button type="button" onClick={() => openRound(round.id)} className={`flex w-full items-baseline gap-3 ${PAD} py-[7px] text-left hover:bg-line/5`}>
        <span className="w-[88px] flex-none font-mono fs-10.5 text-ink-900/80">{stampTime(round.startedAt)}</span>
        <span className={`min-w-0 flex-1 fs-12.5 leading-[1.45] text-pretty ${results.length > 0 ? 'text-ink-100' : 'text-ink-600/88'}`}>{said}</span>
        <span aria-hidden className="text-ink-900/60">›</span>
      </button>
    </li>
  )
}

/** One round: what it left, and its conversation to read. Nobody writes to it. */
function Round({ round }: { round: StandingRound & { results: StandingResult[] } }) {
  const models = useOrbital(useShallow((s) => s.models))
  const up = useOrbital((s) => s.ui.wsStatus === 'open')
  const { messages, loadOlder, exhausted } = useMemberMessages(null, round.sessionId, up)
  return (
    <>
      <div className={`flex-none border-b border-line/10 ${PAD} pt-1 pb-3`}>
        <div className="fs-13 leading-[1.45] font-semibold text-pretty text-ink-100">{round.end === null ? 'At work' : round.words || 'Nothing new'}</div>
        <div className="mt-1 font-mono fs-10.5 text-ink-900/80 [overflow-wrap:anywhere]">
          {[stampTime(round.startedAt) + (round.endedAt === null ? '' : ` – ${stampTime(round.endedAt)}`), round.branch].filter(Boolean).join(' · ')}
        </div>
      </div>
      <div className="min-h-0 flex-1">
        {messages?.length === 0 && round.end !== null ? (
          <p className={`${PAD} py-4 fs-12.5 leading-[1.5] text-ink-600/88`}>This conversation is not kept any more.</p>
        ) : messages && (
          <TranscriptView
            messages={messages} isWorking={round.end === null} models={models} resetKey={round.sessionId} surface="subagent"
            sessionId={round.sessionId} onLoadOlder={loadOlder} exhausted={exhausted} readOnly
          />
        )}
      </div>
    </>
  )
}

function Editing({ draft: was, id, onDone }: { draft: StandingDraft; id: string; onDone: () => void }) {
  const [draft, setDraft] = useState(was)
  const [refused, setRefused] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const wrong = checkDraft(draft)
  const save = async () => {
    setBusy(true)
    const words = await changeAgent(id, draft)
    setBusy(false)
    setRefused(words)
    if (words === null) onDone()
  }
  return (
    <>
      <div className={`min-h-0 flex-1 overflow-y-auto ${PAD} py-4`}><StandingEditor draft={draft} onChange={setDraft} /></div>
      <div className={`flex flex-none flex-wrap items-center gap-2 border-t border-line/10 ${PAD} py-3.5`}>
        {(wrong ?? refused) && <p role="alert" className="w-full fs-12.5 leading-[1.5] text-ink-100">{wrong ?? refused}</p>}
        <Button variant="lit" size="answer" disabled={busy || wrong !== null} onClick={() => void save()}>Save</Button>
        <Button variant="outline" size="answer" disabled={busy} onClick={onDone}>Cancel</Button>
      </div>
    </>
  )
}

/** Only what the user decides: a saved draft carries nothing the server made. */
const draftOf = ({ name, mission, cwd, claudeDirId, model, wakes, hours, may, reserve, mostWaiting, roundMinutes, notify }: StandingDraft): StandingDraft =>
  ({ name, mission, cwd, claudeDirId, model, wakes, hours, may, reserve, mostWaiting, roundMinutes, notify })

function Body({ view }: { view: StandingView }) {
  const { agent, results, rounds, more } = view
  const since = useStanding((s) => s.since)
  const names = useDraftNames()
  return (
    <div className="min-h-0 flex-1 overflow-y-auto pb-6">
      <p className={`${PAD} pt-3 font-mono fs-10.5 text-ink-900/80`}>{since && `Since ${stampTime(since.at)} · ${sinceWords({ since })}`}</p>
      {results.length > 0 && (
        <Section title={`WAITS FOR YOU · ${results.length}`}>
          <ul className="flex flex-col gap-2">{results.map((result) => <Result key={result.id} result={result} open />)}</ul>
        </Section>
      )}
      <Folded title="WHAT IT DOES">
        <Mission draft={agent} />
        <div className="mt-2 border-t border-line/8 pt-2">{draftRows(agent, names).map((row) => <Row key={row.key} label={row.label}>{row.value}</Row>)}</div>
      </Folded>
      {agent.notes && <Folded title="WHAT IT REMEMBERS"><Written text={agent.notes} /></Folded>}
      <section aria-label="Record" className="pt-4">
        <h3 className={`${PAD} pb-1 font-mono fs-10 tracking-[0.16em] text-ink-900/80`}>RECORD</h3>
        {rounds.length === 0 ? <p className={`${PAD} fs-12.5 leading-[1.5] text-ink-600/88`}>It has not worked yet. Each round it does stands here with what came of it.</p>
          : <ul>{rounds.map((round) => <RoundRow key={round.id} round={round} />)}</ul>}
        {more && <div className={`${PAD} pt-2`}><Button variant="outline" size="answer" onClick={() => void loadOlderRounds()}>Older rounds</Button></div>}
      </section>
    </div>
  )
}

function Open({ id, widthPx }: { id: string; widthPx: number }) {
  const agent = useStanding((s) => s.agents.find((a) => a.id === id) ?? (s.view?.agent.id === id ? s.view.agent : undefined))
  const view = useStanding((s) => s.view)
  const roundId = useStanding((s) => s.roundId)
  const round = view?.rounds.find((r) => r.id === roundId)
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const now = useNow(true, 30_000)
  const back = round ? () => openRound(null) : editing ? () => setEditing(false) : null
  useEscapeLayer(true, back ?? closeAgent)
  if (!agent) return null
  const { mark, words } = stateWords(agent, now)
  const paused = agent.state.kind === 'paused'
  return (
    <Panel side="right" widthPx={widthPx} className="relative flex h-full flex-col overflow-hidden">
      <div className={`orbital-band-controls flex-none ${PAD} pt-3 pb-3 ${round ? '' : 'border-b border-line/10'}`}>
        <div className="flex h-[22px] items-center gap-2">
          {back ? <button type="button" onClick={back} className="-ml-[7px] truncate rounded-md px-[7px] py-1 font-mono fs-11 text-sky hover:bg-line/10">‹ {agent.name}</button> : <Kicker>STANDING AGENT</Kicker>}
          <span className="flex-1" />
          {!back && (
            <MenuButton
              aria-label={agent.name}
              align="right"
              entries={[
                { key: 'run', label: 'Run now', disabled: paused || agent.state.kind === 'working', onSelect: () => void runAgent(id) },
                { key: 'pause', label: paused ? 'Resume' : 'Pause', onSelect: () => void pauseAgent(id, !paused) },
                { key: 'edit', label: 'Edit…', onSelect: () => setEditing(true) },
                { key: 'delete', label: 'Delete…', onSelect: () => setDeleting(true) },
              ]}
              renderTrigger={(props) => <HeadButton label="Standing agent actions" {...props}>⋯</HeadButton>}
            />
          )}
          <HeadButton label="Close the standing agent" onClick={closeAgent}><CloseGlyph /></HeadButton>
        </div>
        {!back && (
          <>
            <div className="mt-2 fs-18 leading-[1.3] font-bold text-ink-100 [overflow-wrap:anywhere]">{agent.name}</div>
            <div className="mt-1.5 flex items-center gap-2 font-mono fs-10.5 text-ink-900/80"><StandingMark mark={mark} /><span className={mark === 'working' ? 'text-accent' : ''}>{words}</span></div>
          </>
        )}
      </div>
      {round ? <Round key={round.id} round={round} /> : editing ? <Editing id={id} draft={draftOf(agent)} onDone={() => setEditing(false)} /> : view && <Body view={view} />}
      <Dialog
        open={deleting}
        title={`Delete ${agent.name}?`}
        onClose={() => setDeleting(false)}
        footer={
          <>
            <Button variant="ghost" size="lg" autoFocus onClick={() => setDeleting(false)}>Cancel</Button>
            <Button variant="lit" size="lg" onClick={() => { setDeleting(false); void deleteAgent(id) }}>Delete</Button>
          </>
        }
      >
        <p className="fs-13 leading-[1.6] text-ink-600/92 [text-wrap:pretty]">Its record, its results and what it remembers go with it. The branches it made stay.</p>
      </Dialog>
    </Panel>
  )
}

/** The open standing agent, in the detail panel's place. */
export function StandingPanel({ widthPx }: { widthPx: number }) {
  const id = useStanding((s) => s.openId)
  return id === null ? null : <Open key={id} id={id} widthPx={widthPx} />
}
