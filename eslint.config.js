import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'
import prettier from 'eslint-config-prettier/flat'
import globals from 'globals'

/**
 * One flat config for the whole monorepo. The workspaces differ only in
 * their globals and their React rules, so they are blocks here rather than
 * three configs that would drift apart.
 *
 * Type-aware rules are on (`recommendedTypeChecked`), which is what makes
 * floating promises and bad awaits visible. The `no-unsafe-*` family and
 * `no-explicit-any` are off: this codebase reads the CLI's undocumented
 * transcript JSON, where `any` at the boundary is the honest type.
 */
export default tseslint.config(
  {
    ignores: [
      '**/dist/',
      '**/node_modules/',
      '**/coverage/',
      'web/dist-mobile/',
      'web/storybook-static/',
      'mobile/android/',
      'server/drizzle/',
      'desktop/release/',
      'design/',
      'site/.astro/',
      'site/public/demo/',
      // Worktrees hold a second copy of the repo; linting it doubles everything.
      '.worktrees/',
      '.claude/',
      '.superpowers/',
    ],
  },

  js.configs.recommended,
  tseslint.configs.recommendedTypeChecked,

  {
    languageOptions: {
      parserOptions: {
        projectService: {
          // Config files that no tsconfig includes.
          allowDefaultProject: [
            'web/vitest.config.ts',
            'server/vitest.config.ts',
            'server/drizzle.config.ts',
            'shared/vitest.config.ts',
            'relay/vitest.config.ts',
          ],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      // Interpolating a number or boolean into a template is fine.
      '@typescript-eslint/restrict-template-expressions': [
        'error',
        { allowNumber: true, allowBoolean: true, allowNullish: true },
      ],
      // A leading underscore is how this codebase marks a deliberate discard.
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
          destructuredArrayIgnorePattern: '^_',
        },
      ],
      // An `async function*` that never yields is how the model-catalog probe
      // parks the CLI on stdin without billing a turn.
      'require-yield': 'off',
    },
  },

  {
    files: ['server/**/*.ts', 'desktop/**/*.ts', 'scripts/**/*.ts', 'mobile/*.ts'],
    languageOptions: { globals: globals.node },
  },

  {
    files: ['web/**/*.{ts,tsx}'],
    languageOptions: { globals: globals.browser },
    extends: [reactHooks.configs.flat['recommended-latest']],
    rules: {
      // The React Compiler rules this plugin now ships assume a pure-render
      // codebase. The map is not one: it initialises refs lazily during render,
      // holds the outgoing target while a panel animates out, and mutates
      // three.js objects from a frame loop on purpose. `rules-of-hooks`,
      // `exhaustive-deps` and `set-state-in-render` stay on — those catch bugs.
      'react-hooks/refs': 'off',
      'react-hooks/immutability': 'off',
      'react-hooks/purity': 'off',
      'react-hooks/set-state-in-effect': 'off',
      // A store action read through a selector (`useOrbital((s) => s.load)`)
      // is not a method that needs its `this` — no store method uses one.
      '@typescript-eslint/unbound-method': 'off',
    },
  },
  // shared/ also runs in the phone's WebView, where Node globals do not
  // exist; a `Buffer` here would only fail on the device.
  {
    files: ['shared/src/**/*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'Buffer', message: 'shared/ runs in a WebView; use Uint8Array.' },
        { name: 'process', message: 'shared/ runs in a WebView.' },
        { name: 'require', message: 'shared/ runs in a WebView.' },
        { name: '__dirname', message: 'shared/ runs in a WebView.' },
      ],
    },
  },
  {
    files: ['web/vite.config.ts', 'web/vite.mobile.config.ts', 'web/vitest.config.ts', 'server/*.config.ts'],
    languageOptions: { globals: globals.node },
  },

  {
    files: ['**/test/**/*.{ts,tsx}', '**/*.test.{ts,tsx}'],
    rules: {
      // Tests reach into internals and stub things out on purpose.
      '@typescript-eslint/unbound-method': 'off',
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/no-unsafe-function-type': 'off',
    },
  },

  // This file, and anything else plain JS: no type information to lint with.
  {
    files: ['**/*.{js,mjs,cjs}'],
    extends: [tseslint.configs.disableTypeChecked],
  },
  // The icon and signing scripts electron-builder runs under Node, and the
  // phone's and the browser extension's icon generators; the `.cjs` hook has to be CommonJS, so `require`
  // is how it imports.
  {
    files: ['desktop/build/*.{mjs,cjs}', 'desktop/electron-builder.*.cjs', 'mobile/scripts/*.mjs', 'browser-extension/scripts/*.mjs'],
    languageOptions: { globals: globals.node },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },

  prettier,
)
