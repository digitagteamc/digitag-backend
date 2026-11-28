// ESLint 9 flat config. `npm run lint` had no config at all since the ESLint 9
// upgrade, so it always failed before checking a single file.
const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  {
    ignores: ['node_modules/**', 'scratch/**', 'coverage/**', 'prisma/migrations/**'],
  },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
      'no-empty': ['error', { allowEmptyCatch: true }],
      // `const { Buffer } = require('buffer')` is an explicit import, not a shadowing bug.
      'no-redeclare': ['error', { builtinGlobals: false }],
    },
  },
  {
    files: ['tests/**/*.js'],
    languageOptions: { globals: { ...globals.node } },
  },
];
