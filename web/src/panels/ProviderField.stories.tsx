import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { NO_CAPABILITIES, type ApiProvider, type ProviderStatus } from '@orbital/shared/providers'
import { BUILT_IN_MODES } from '../lib/providers'
import { ProviderField, type ProviderFieldProps } from './ProviderField'
import { SignInNote } from './SignInNote'

const provider = (id: string, name: string, status: ProviderStatus = 'ready', message: string | null = null): ApiProvider => ({
  id, name, status, message, models: null, capabilities: NO_CAPABILITIES, modes: BUILT_IN_MODES,
})

function Field(args: ProviderFieldProps) {
  const [value, setValue] = useState(args.value)
  return (
    <div className={args.touch ? 'w-[358px]' : 'w-[410px]'}>
      <ProviderField {...args} value={value} onChange={setValue} />
    </div>
  )
}

/** Canvas 84c: two in a row, what cannot be chosen, four in the same height. */
const meta = {
  title: 'Panels/ProviderField',
  component: ProviderField,
  args: { providers: [], value: 'claude', lastHere: null, onChange: () => {}, onSettings: () => {} },
  render: (args) => <Field {...args} />,
} satisfies Meta<typeof ProviderField>
export default meta
type Story = StoryObj<typeof meta>

export const Two: Story = {
  args: { providers: [provider('claude', 'Claude'), provider('codex', 'Codex')], value: 'codex', lastHere: 'codex' },
}

export const NotSignedIn: Story = {
  args: {
    providers: [provider('claude', 'Claude'), provider('codex', 'Codex', 'not_logged_in', 'Codex isn’t signed in.')],
    onLogIn: () => {},
  },
}

export const SigningIn: Story = {
  args: {
    ...NotSignedIn.args,
    signingIn: 'codex',
    signInNote: (
      <>
        Finish signing in in the browser.{' '}
        <SignInNote account={{ state: 'signing_in', page: 'https://example.com/login', code: null, from: null }} onOpenPage={() => {}} onUseCode={() => {}} />
      </>
    ),
    onCancelLogIn: () => {},
  },
}

/** Canvas 84g: the phone's, which has no Settings to lead to. */
export const Touch: Story = {
  args: { ...NotSignedIn.args, lastHere: 'claude', touch: true, onSettings: undefined },
}

export const TooOld: Story = {
  args: {
    providers: [provider('claude', 'Claude'), provider('codex', 'Codex', 'too_old', 'Codex 0.98.0 is too old; Orbital needs 0.128.0.')],
  },
}

export const Four: Story = {
  args: {
    providers: [
      provider('claude', 'Claude'), provider('codex', 'Codex'), provider('antigravity', 'Antigravity'),
      provider('grok-build', 'Grok Build', 'not_logged_in', 'Grok Build isn’t signed in.'),
    ],
    value: 'codex',
  },
}
