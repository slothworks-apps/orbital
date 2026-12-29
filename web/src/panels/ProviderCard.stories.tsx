import type { Meta, StoryObj } from '@storybook/react-vite'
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
    accountActions: { onLogIn: nothing, onOpenPage: nothing, onCancel: nothing, onSwitch: nothing },
  },
  decorators: [(Story) => <div className="w-[620px]"><Story /></div>],
} satisfies Meta<typeof ProviderCard>
export default meta
type Story = StoryObj<typeof meta>

export const NotFound: Story = {
  args: { program: { state: 'not_found', message: 'Orbital looked on your PATH. Install it, or say where it is.' } },
}
export const TooOld: Story = {
  args: { program: { state: 'too_old', version: '0.98.0', message: 'Orbital needs 0.128.0 or newer. Update it the way you installed it.' } },
}
export const SignedOut: Story = { args: { account: { state: 'signed_out' } } }
export const SigningIn: Story = { args: { account: { state: 'signing_in', canReopen: true } } }
export const SignedIn: Story = { args: { account: { state: 'signed_in', name: 'jan@acme.com', plan: 'ChatGPT Plus' } } }
