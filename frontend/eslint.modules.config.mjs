/**
 * `npm run lint:modules` — the one rule every composed module must meet.
 *
 * eslint.config.mjs applies this repository's house style to this
 * repository's code and skips modules composed from elsewhere (they are
 * linted by their own repository's rules). The SDK boundary is different:
 * it is the platform's contract, so it is checked here for every module in
 * the tree, builtin or external, and nothing else is.
 */
import importPlugin from 'eslint-plugin-import';
import tsParser from '@typescript-eslint/parser';
import {
  MODULE_BOUNDARY_IGNORES,
  MODULE_RESOLVER_SETTINGS,
  MODULE_SOURCE_FILES,
  moduleBoundaryRule,
} from './eslint.module-boundary.mjs';

export default [
  { ignores: ['**/node_modules/**', ...MODULE_BOUNDARY_IGNORES] },
  {
    files: MODULE_SOURCE_FILES,
    plugins: { import: importPlugin },
    // Inline directives are ignored: module code carries disable comments for
    // rules this config does not load, and the boundary is not something a
    // module may switch off for itself. Sanctioned crossings are listed in
    // eslint.module-boundary.mjs.
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: 'off' },
    languageOptions: {
      parser: tsParser, // parses JS, JSX, TS and TSX alike
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    settings: MODULE_RESOLVER_SETTINGS,
    rules: { 'import/no-restricted-paths': moduleBoundaryRule() },
  },
];
