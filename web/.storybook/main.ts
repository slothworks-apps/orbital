import { fileURLToPath } from 'node:url'
import type { StorybookConfig } from '@storybook/react-vite'
import { mergeConfig } from 'vite'

/**
 * The catalogue of the UI primitives (spec 2026-11-09-design-system-and-storybook-design).
 * Storybook builds with the app's own `vite.config.ts` — Tailwind, React and
 * the theme — so a story renders exactly what the app renders.
 */
const config: StorybookConfig = {
  stories: ['../src/**/*.mdx', '../src/**/*.stories.tsx'],
  addons: ['@storybook/addon-docs'],
  framework: { name: '@storybook/react-vite', options: {} },
  // The app's dev server pins a port and proxies `/api` to Orbital; the
  // catalogue talks to no server and must not fight the app for its port.
  // A phone story pulls in the push plugin, whose web side needs the same stand-in as in `vite.mobile.config.ts`.
  viteFinal: (vite) =>
    mergeConfig(
      { ...vite, server: { ...vite.server, port: undefined, strictPort: false, proxy: undefined } },
      { resolve: { alias: { 'firebase/messaging': fileURLToPath(new URL('../src/mobile/platform/firebaseWebStub.ts', import.meta.url)) } } },
    ),
}
export default config
