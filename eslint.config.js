import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      'assembly/**',
      'build/**',
      'dist/**',
      'public/**',
      'node_modules/**',
      'scripts/types/**',
    ],
  },
  {
    files: ['**/*.{ts,tsx}'],
    plugins: {
      '@typescript-eslint': tseslint.plugin,
    },
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        project: './tsconfig.eslint.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
      'no-unused-vars': 'off',
    },
  },
  // Gameplay time is pause-aware: the wall clock keeps running through pause and hit-stop, so a cooldown
  // or an effect duration read from it is shortened by every pause. Use the GameClock
  // (src/game/systems/game-clock.ts) or the run's own `Game.modeElapsedMs`. A genuine wall-clock need
  // (a persisted timestamp) keeps `Date.now()` with an inline disable that says why. Network code
  // (src/net) and render-only code (src/webgpu, src/viewWebGL2) are deliberately outside this list.
  {
    files: [
      'src/game.ts',
      'src/game/**/*.ts',
      'src/controller.ts',
      'src/controller/**/*.ts',
      'src/replay/**/*.ts',
      'src/effects/**/*.ts',
      'src/versus/**/*.ts',
      'src/bot/**/*.ts',
    ],
    rules: {
      'no-restricted-properties': [
        'error',
        {
          object: 'Date',
          property: 'now',
          message:
            'Wall-clock time ignores pause. Use GameClock (src/game/systems/game-clock.ts) for cooldowns and durations; ' +
            'for a persisted timestamp keep Date.now() with an eslint-disable comment that says why.',
        },
      ],
    },
  },
  // Build/dev scripts: plain Node ESM/CJS, linted with the recommended JS rules.
  {
    files: ['scripts/**/*.{mjs,cjs,js}'],
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      ...js.configs.recommended.rules,
      'no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
    },
  },
  // CommonJS scripts (screenshot.cjs, rendererUrl.cjs).
  {
    files: ['scripts/**/*.cjs'],
    languageOptions: { sourceType: 'commonjs', globals: { ...globals.node } },
  },
);
