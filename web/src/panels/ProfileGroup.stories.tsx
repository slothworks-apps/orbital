import type { Meta, StoryObj } from '@storybook/react-vite'
import { ProfileAccount, ProfileGroup } from './ProfileGroup'

const nothing = () => {}

/** Canvas 84e: a profile of another provider, and its account in every state. */
const meta = {
  title: 'Panels/ProfileGroup',
  component: ProfileAccount,
  args: {
    account: { state: 'signed_in', name: 'jan@acme.com', plan: 'ChatGPT Plus' },
    actions: { onLogIn: nothing, onCancel: nothing, onSwitch: nothing },
    onExperimental: nothing,
  },
  render: (args) => (
    <div className="w-[620px]">
      <ProfileGroup provider="Codex">
        <div className="flex items-center gap-[13px] px-4 py-3">
          <div className="w-[190px] flex-none">
            <div className="fs-13.5 font-semibold text-ink-100">Personal</div>
            <div className="font-mono fs-11 text-ink-900/70">~/.codex</div>
          </div>
          <ProfileAccount {...args} />
        </div>
      </ProfileGroup>
    </div>
  ),
} satisfies Meta<typeof ProfileAccount>
export default meta
type Story = StoryObj<typeof meta>

export const SignedIn: Story = {}
export const SignedOut: Story = { args: { account: { state: 'signed_out' } } }
export const SigningIn: Story = { args: { account: { state: 'signing_in', page: 'https://example.com/login', code: null, from: null } } }
export const NotFound: Story = { args: { account: { state: 'unavailable', why: 'Codex not found' } } }
