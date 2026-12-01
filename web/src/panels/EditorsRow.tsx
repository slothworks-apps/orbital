import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import { reportError } from '../lib/errors'
import { homePath } from '../lib/format'
import { getSocket } from '../lib/socket'
import type { IdeEditorWindow } from '../lib/types'
import { Row } from './settingsRows'

/** The server's topic for the connected editors (`IDE_TOPIC` in `server/src/ide/protocol.ts`). */
const IDE_TOPIC = 'ide'

const VS_CODE_EXTENSION_URL = 'https://marketplace.visualstudio.com/items?itemName=anthropic.claude-code'
const JETBRAINS_PLUGIN_URL = 'https://docs.claude.com/en/docs/claude-code/jetbrains'

/** The editor windows Orbital is connected to, read once and then followed on the `ide` topic. */
function useConnectedEditors(): IdeEditorWindow[] | null {
  const [editors, setEditors] = useState<IdeEditorWindow[] | null>(null)
  useEffect(() => {
    let live = true
    // A push that lands before the first read answers is newer than that answer.
    let pushed = false
    const off = getSocket().subscribe(IDE_TOPIC, (msg: { type?: string; editors?: IdeEditorWindow[] }) => {
      if (msg?.type !== 'ide_editors' || !Array.isArray(msg.editors)) return
      pushed = true
      setEditors(msg.editors)
    })
    api
      .ideEditors()
      .then(({ editors: next }) => live && !pushed && setEditors(next))
      .catch((err) => reportError(err, 'Failed to read the connected editors'))
    return () => {
      live = false
      off()
    }
  }, [])
  return editors
}

function ExternalLink({ href, children }: { href: string; children: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="whitespace-nowrap text-sky no-underline transition-colors hover:text-sky-soft"
    >
      {children}
    </a>
  )
}

/** The status line's dot: filled like a device that is online, hollow like one that is not (74b). */
function StatusDot({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      className={[
        'box-border block h-[7px] w-[7px] flex-none rounded-full',
        on ? 'bg-ink-500/85' : 'border-[1.3px] border-ink-900/60',
      ].join(' ')}
    />
  )
}

function statusLabel(count: number): string {
  if (count === 0) return 'no editor connected'
  return count === 1 ? '1 editor connected' : `${count} editors connected`
}

/**
 * Settings → General → CLAUDE CODE → Editors (spec
 * 2026-12-01-editor-setup-hint-design; canvas `Feature - Editors in Settings`
 * 74a/74b): which editors the IDE bridge is connected to, and with nothing
 * connected, what it needs. Read-only: nothing here can be clicked but the
 * two links.
 */
export function EditorsRow() {
  const editors = useConnectedEditors()
  // Until the first read answers, the row says nothing it might take back.
  if (editors === null) return null
  const none = editors.length === 0
  return (
    <>
      <Row
        title="Editors"
        desc={
          <span className="flex flex-col gap-0.5">
            <span>The composer sees the file open in VS Code or a JetBrains IDE, and the lines you select there.</span>
            {none && (
              <span>
                It needs <ExternalLink href={VS_CODE_EXTENSION_URL}>Claude Code for VS Code</ExternalLink> or the{' '}
                <ExternalLink href={JETBRAINS_PLUGIN_URL}>Claude Code plugin for JetBrains</ExternalLink>. Orbital
                connects to a running editor on its own.
              </span>
            )}
          </span>
        }
      >
        <span className="flex items-center gap-2 pt-0.5 font-mono fs-11 leading-[1.5] text-ink-500/82">
          <StatusDot on={!none} />
          {statusLabel(editors.length)}
        </span>
      </Row>
      {!none && (
        <>
          <div className="py-1.5">
            <span className="font-mono fs-10 tracking-[0.18em] text-ink-900/60">CONNECTED · THIS MAC</span>
          </div>
          {editors.map((editor, i) => (
            <div key={i} className="grid grid-cols-[1fr_320px] items-start gap-6 border-t border-line/8 py-2.5">
              <div className="flex min-w-0 items-baseline gap-2.5">
                <span className="whitespace-nowrap fs-13.5 font-semibold text-ink-100">{editor.ideName}</span>
                <span className="whitespace-nowrap font-mono fs-11 text-ink-900/55">
                  {editor.workspaceFolders.length === 1 ? '1 folder' : `${editor.workspaceFolders.length} folders`}
                </span>
              </div>
              <div data-selectable className="flex min-w-0 flex-col gap-[3px] font-mono fs-11 leading-[1.5] text-ink-500/82">
                {editor.workspaceFolders.map((folder) => (
                  // 74b: a long path is cut from the left, so its last folders stay; the full one is the tooltip.
                  <span
                    key={folder}
                    title={folder}
                    className="block overflow-hidden text-ellipsis whitespace-nowrap text-left [direction:rtl]"
                  >
                    <bdi>{homePath(folder)}</bdi>
                  </span>
                ))}
              </div>
            </div>
          ))}
        </>
      )}
    </>
  )
}
