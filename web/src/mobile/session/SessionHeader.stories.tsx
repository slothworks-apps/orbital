import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import { HOUSTON_SETTING } from '@orbital/shared/houston'
import { BILLING, INFRA, MODELS, TAGS } from '../../../../site/demo/fake/fixtures'
import type { ApiSession, GitLocation } from '../../lib/types'
import { useOrbital } from '../../store/store'
import { useMobile } from '../state'
import { SessionHeader } from './SessionHeader'

const GIT: GitLocation = { ref: 'feat/settings-store', detached: false, worktree: true, defaultBranch: false }

const FULL: ApiSession = {
  ...BILLING,
  title: 'Settings migration to the new store, with a fallback',
  cwd: '/Users/demo/work/orbit-ui',
  git: GIT,
  branch: {
    lines: { parent: 'main', committed: { added: 300, removed: 40 }, uncommitted: { added: 12, removed: 8 } },
    pr: {
      number: 214, url: 'https://github.com/example/orbit-ui/pull/214', state: 'open', review: 'approved',
      checks: { passed: 8, failed: 0, pending: 3 }, base: 'main',
    },
  },
  otherTrees: [{ root: '/Users/demo/work/orbit-ui/.claude/worktrees/docs', git: { ...GIT, ref: 'docs/settings' }, agents: ['Write the docs'] }],
  status: 'idle',
  limitWait: {
    resetsAt: new Date(new Date().setHours(23, 30, 0, 0)).toISOString(), windowKind: 'five_hour', windowLabel: '5-hour',
    cancelled: false, willContinue: true, queued: [], autoContinue: true,
  },
  subagents: ['tests', 'lint', 'docs'].map((label, i) => ({
    id: label, label, state: 'working', startedAt: Date.now() - i * 60_000,
  })) as unknown as ApiSession['subagents'],
  backgroundTasks: [{ id: 'dev', label: 'npm run dev', state: 'running', startedAt: Date.now() }] as unknown as ApiSession['backgroundTasks'],
  progress: { done: 4, total: 7, frozen: false } as ApiSession['progress'],
  contextUsedTokens: 311_000,
  noteCount: 12,
  alert: { armed: [{ moment: { kind: 'stop' }, armedAt: Date.now() }], proposals: [] },
}

const meta = {
  title: 'Phone/SessionHeader',
  component: SessionHeader,
  args: { session: FULL, offline: false, onBack: () => {} },
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => {
      // The phone offers a feature by its Mac's version; this one has them all.
      // Set before the first render: the version is read once, not subscribed to.
      useState(() => {
        useMobile.setState({ macVersion: '999.0.0', macName: 'studio-mbp', asOf: Date.now() - 3_600_000 })
        useOrbital.setState({ models: MODELS, tags: TAGS, settings: {} })
      })
      return (
        <div className="min-h-screen max-w-[430px]">
          <div className="border-b border-line/14">
            <Story />
          </div>
        </div>
      )
    },
  ],
} satisfies Meta<typeof SessionHeader>
export default meta

type Story = StoryObj<typeof meta>

/** The longest state beside every counter; only the title is cut. Its tap opens Session details. */
export const Fullest: Story = {}

/** Nothing to count: title, ring, state. */
export const Quiet: Story = {
  args: {
    session: {
      ...BILLING, title: 'Recipe search', status: 'idle', git: { ...GIT, ref: 'main', worktree: false, defaultBranch: true },
      subagents: [], backgroundTasks: [], noteCount: 0,
    },
  },
}

/** The one permission mode that leaves a mark. */
export const SkipsChecks: Story = { args: { session: { ...BILLING, permissionMode: 'bypassPermissions' } } }

/** Its Mac is asleep: values stay, nothing can be changed. */
export const Asleep: Story = { args: { session: { ...FULL, limitWait: null, status: 'working' }, offline: true } }

/** Started in Terminal: no ring, read only. */
export const Terminal: Story = { args: { session: { ...INFRA, git: null } } }

/** 89g: it leads a crew, with Houston on. The members come last, and › says they are a screen; the title's sheet ends with Houston. */
export const LeadsACrew: Story = {
  decorators: [
    (Story) => {
      useState(() => {
        useMobile.setState({ ready: true })
        useOrbital.setState({ settings: { [HOUSTON_SETTING.enabled]: 'true' } })
      })
      return <Story />
    },
  ],
  args: {
    session: { ...FULL, limitWait: null, status: 'working' },
    whole: {
      ...FULL, limitWait: null, status: 'working',
      crew: { leadStatus: 'working', members: 10, working: 3, waiting: 0, paused: null, rev: 1 },
    },
  },
}
