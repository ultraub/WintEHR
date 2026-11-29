/**
 * The module SDK boundary, as data shared by eslint.config.mjs and
 * eslint.modules.config.mjs (docs/MODULES.md, "The module SDK").
 *
 * A module may import its own files, third-party packages, and the SDK
 * (src/modules/sdk.js). It may not reach into the application or into
 * another module. The rule is stated per module directory, so it holds at
 * any nesting depth and for TypeScript as well as JavaScript.
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const modulesDir = join(here, 'src', 'modules');

// Under src/modules/ for historical reasons; not manifest modules.
const NON_MANIFEST = new Set(['cds-studio', 'ui-composer', '__tests__']);
export const EXTERNAL_MARKER = '.wintehr-external.json';

/** Every manifest-module directory currently in the tree, builtin and composed. */
export const moduleDirs = () =>
  readdirSync(modulesDir).filter(
    (name) => !NON_MANIFEST.has(name) && statSync(join(modulesDir, name)).isDirectory(),
  );

/** Modules composed from another repository by scripts/sync-modules.py. */
export const externalModuleDirs = () =>
  moduleDirs().filter((name) => existsSync(join(modulesDir, name, EXTERNAL_MARKER)));

export const MODULE_SOURCE_FILES = ['src/modules/*/**/*.{js,jsx,ts,tsx}'];
export const MODULE_BOUNDARY_IGNORES = [
  'src/modules/{cds-studio,ui-composer}/**',
  'src/modules/**/__tests__/**',
  'src/modules/**/*.{test,spec}.{js,jsx,ts,tsx}',
  'src/modules/**/node_modules/**',
];

/**
 * The complete list of sanctioned crossings, in one reviewable place (module
 * code cannot opt out with a disable comment: lint:modules ignores those).
 * Paths are relative to src/. Phase 1 of the platform roadmap moved OWNERSHIP
 * of these pages to their modules without moving the files (docs/MODULES.md).
 */
const DOCUMENTED_EXCEPTIONS = {
  'quality-analytics': ['./pages/Analytics.js', './pages/QualityMeasuresPage.js', './pages/CareGapsPage.js'],
  scheduling: ['./pages/Schedule.js'],
};

export const moduleBoundaryRule = () => [
  'error',
  {
    basePath: here,
    zones: moduleDirs().map((key) => ({
      target: `./src/modules/${key}`,
      from: './src',
      except: [`./modules/${key}`, './modules/sdk.js', ...(DOCUMENTED_EXCEPTIONS[key] || [])],
      message:
        'Module code imports platform APIs from the SDK only (src/modules/sdk.js) — see docs/MODULES.md.',
    })),
  },
];

export const MODULE_RESOLVER_SETTINGS = {
  'import/resolver': { node: { extensions: ['.ts', '.tsx', '.js', '.jsx', '.json', '.mjs'] } },
};
