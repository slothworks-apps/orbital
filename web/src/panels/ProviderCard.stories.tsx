import type { Meta, StoryObj } from '@storybook/react-vite'
import type { SigningIn } from '../lib/profileAccount'
import { ProviderCard } from './ProviderCard'

const nothing = () => {}

/** Canvas 84e: the states of the program, then of the account. */
const meta = {
  title: 'Panels/ProviderCard',
  component: ProviderCard,
  args: {
    name: 'Codex',
    maker: 'OpenAI',
    path: '',
    onSetPath: nothing,
    onCheck: nothing,
    onInstallGuide: nothing,
    program: { state: 'found', path: '/opt/homebrew/bin/codex', version: '0.147.0' },
    accountActions: { onLogIn: nothing, onOpenPage: nothing, onUseCode: nothing, onCancel: nothing, onSwitch: nothing },
  },
  decorators: [(Story) => <div className="w-[620px]"><Story /></div>],
} satisfies Meta<typeof ProviderCard>
export default meta
type Story = StoryObj<typeof meta>

export const NotFound: Story = {
  args: { program: { state: 'not_found', message: 'Orbital looked on your PATH. Install it, or say where it is.' } },
}
export const TooOld: Story = {
  args: { program: { state: 'too_old', version: '0.98.0', message: 'Orbital needs 0.128.0 or newer. Update it the way you installed it; Orbital checks again by itself.' } },
}
export const SignedOut: Story = { args: { account: { state: 'signed_out' } } }
const RUNNING: SigningIn = { state: 'signing_in', page: 'https://example.com/login', code: null, from: null }
export const SigningInHere: Story = { args: { account: RUNNING } }
/** Started on a device other than the one the program is on. */
export const SigningInWithACode: Story = { args: { account: { ...RUNNING, code: 'ABCD-1234' } } }
export const SigningInElsewhere: Story = { args: { account: { ...RUNNING, page: null, from: 'Pixel 8' } } }
export const LoginFailed: Story = { args: { account: { state: 'signed_out', message: 'The browser sign-in timed out. Try again.' } } }
export const SignedIn: Story = { args: { account: { state: 'signed_in', name: 'jan@acme.com', plan: 'ChatGPT Plus' } } }
