import { useEffect, useState } from 'react'
import { thisDevice } from '../lib/platform'
import { IDE_TOPIC, type IdeEditorWindow, type IdeEditorsEvent } from '@orbital/shared/ide'
import { api } from '../lib/api'
import { reportError } from '../lib/errors'
import { homePath } from '../lib/format'
import { getSocket } from '../lib/socket'
import { MemberDot } from '../ui/MemberDot'
import { Kicker, Row } from './settingsRows'

const VS_CODE_EXTENSION_URL = 'https://marketplace.visualstudio.com/items?itemName=anthropic.claude-code'
const JETBRAINS_PLUGIN_URL = 'https://docs.claude.com/en/docs/claude-code/jetbrains'

/**
 * The editor windows Orbital is connected to: read whenever the socket opens,
 * so a change missed while it was down is caught up on, and followed on the
 * `ide` topic in between.
 */
function useConnectedEditors(): IdeEditorWindow[] | null {
  const [editors, setEditors] = useState<IdeEditorWindow[] | null>(null)
  useEffect(() => {
    const socket = getSocket()
    let live = true
    // Bumped by every push and every read, so an answer older than either is dropped.
    let latest = 0
    const read = () => {
      const asked = ++latest
      api
        .ideEditors()
        .then((answer) => {
          if (live && asked === latest && Array.isArray(answer?.editors)) setEditors(answer.editors)
        })
        .catch((err) => reportError(err, 'Failed to read the connected editors'))
    }
    const off = socket.subscribe(IDE_TOPIC, (msg: Partial<IdeEditorsEvent>) => {
      if (msg?.type !== 'ide_editors' || !Array.isArray(msg.editors)) return
      latest++
      setEditors(msg.editors)
    })
    // Called at once with the current status: an open socket reads now.
    const offStatus = socket.onStatusChange((status) => {
      if (status === 'open') read()
    })
    return () => {
      live = false
      off()
      offStatus()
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
          {/* 74b: the device dot — filled ink while connected, a hollow ring like an offline device. */}
          <MemberDot state={none ? 'offline' : 'update'} sizePx={7} />
          {statusLabel(editors.length)}
        </span>
      </Row>
      {!none && (
        <>
          <div className="py-1.5">
            <Kicker>{`CONNECTED · ${thisDevice().toUpperCase()}`}</Kicker>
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
