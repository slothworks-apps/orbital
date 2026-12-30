import { useMemo, useState } from 'react'
import { DEFAULT_PROVIDER } from '@orbital/shared/providers'
import { CLAUDE_CODE_SETUP_URL, claudeCodeFoot, claudeCodeUpdateOf } from '../lib/claudeCodeUpdate'
import { copyToClipboard } from '../lib/clipboard'
import { wslDistro } from '../lib/platform'
import { useOrbital } from '../store/store'
import { Button } from '../ui/Button'
import { CommandWords } from '../ui/MapNotice'

/**
 * The versions at the foot of the Settings sidebar (canvas 1h), and what the
 * `claude-code` line adds when a newer Claude Code is out (canvas `Feature -
 * Claude Code update` 82c): `→ <version>`, the command with Copy command —
 * or the setup page when Orbital cannot tell how it was installed — and when
 * the last check ran. It only grows when there is something to say, and it
 * sits at the bottom of the sidebar, so the tabs above never move.
 *
 * A failed check shows nothing of its own: what was last known stays, with
 * the time of the last check that worked.
 */
export function SettingsVersions({ orbitalVersion }: { orbitalVersion: string }) {
  const settings = useOrbital((s) => s.settings)
  const providers = useOrbital((s) => s.providers)
  const update = useMemo(() => claudeCodeUpdateOf(settings), [settings])
  const wsl = wslDistro()
  const foot = claudeCodeFoot(update, { wsl: wsl !== null, now: Date.now() })
  // Which command was copied, so a different one starts uncopied.
  const [copied, setCopied] = useState<string | null>(null)

  return (
    // 82c: 10/12 padding, its parts 6 apart, mono 10 at 1.6.
    <div title={foot.tip} className="flex flex-col gap-1.5 px-3 py-2.5 font-mono fs-10 leading-[1.6] text-ink-900/60">
      <div>
        <div>orbital {orbitalVersion}</div>
        {/* The server reads the CLI's version; when it cannot, the line stays out. */}
        {update.installed && (
          <div>
            <span className={foot.arrow ? 'text-ink-500/85' : undefined}>claude-code {update.installed}</span>
            {foot.arrow && <span className="whitespace-nowrap text-ink-500/85"> {foot.arrow}</span>}
          </div>
        )}
        {/* Canvas 84e: the program of every other provider that has one. */}
        {providers
          .filter((p) => p.id !== DEFAULT_PROVIDER && p.program?.version)
          .map((p) => (
            <div key={p.id}>
              {p.id} {p.program?.version}
            </div>
          ))}
        {/* Under WSL, the distribution the sessions run in (spec
            2026-12-12-windows-and-linux-desktop-design). */}
        {wsl && <div>wsl {wsl}</div>}
      </div>
      {foot.wsl && <div>in the WSL shell, not PowerShell</div>}
      {foot.command && (
        <>
          {/* The toast's command well at the foot's size: 6/8, 6 radius, 1.5; wrapped, never cut. */}
          <div className="flex items-start gap-1.5 rounded-[6px] border border-line/12 bg-space/60 px-2 py-1.5 leading-[1.5] text-ink-100">
            <span aria-hidden className="flex-none select-none text-ink-900/45">
              $
            </span>
            <CommandWords command={foot.command} />
          </div>
          <Button
            variant="foot-chip"
            size="foot"
            className="self-start"
            aria-pressed={copied === foot.command}
            onClick={() => {
              void copyToClipboard(foot.command ?? '')
              setCopied(foot.command ?? null)
            }}
          >
            {copied === foot.command ? '✓ Copied' : 'Copy command'}
          </Button>
        </>
      )}
      {foot.setupLink && (
        <a
          href={CLAUDE_CODE_SETUP_URL}
          target="_blank"
          rel="noreferrer"
          className="self-start text-sky no-underline transition-colors hover:text-sky-soft"
        >
          Setup page ↗
        </a>
      )}
      {foot.checked && <div>{foot.checked}</div>}
    </div>
  )
}
