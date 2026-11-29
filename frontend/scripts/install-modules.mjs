#!/usr/bin/env node
/**
 * `npm run modules:install` — install the packages composed modules declare
 * (docs/MODULES.md, "Module dependencies") without touching the platform's
 * lockfile.
 *
 * package-lock.json is the PLATFORM's lock and is tracked. A deployment that
 * composes external modules resolves a larger tree; that resolution is the
 * deployment's, so it is kept beside it as package-lock.modules.json
 * (untracked) and the tracked file is put back as it was. On the next run the
 * composition's lock is used again, so the same composition installs the same
 * versions. The Docker images do the same swap when the file is present.
 *
 * With no module composed this is a plain `npm install --legacy-peer-deps`.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const frontend = join(dirname(fileURLToPath(import.meta.url)), '..');
const platformLock = join(frontend, 'package-lock.json');
const compositionLock = join(frontend, 'package-lock.modules.json');
const run = (command, args) => spawnSync(command, args, { cwd: frontend, stdio: 'inherit' }).status ?? 1;

const original = readFileSync(platformLock, 'utf8');
if (existsSync(compositionLock)) copyFileSync(compositionLock, platformLock);

let status;
try {
  status = run('npm', ['install', '--legacy-peer-deps', ...process.argv.slice(2)]);
  if (status === 0) {
    const resolved = readFileSync(platformLock, 'utf8');
    if (resolved !== original) {
      writeFileSync(compositionLock, resolved);
      console.log('modules:install: this composition\'s resolution saved to package-lock.modules.json (untracked)');
    }
  }
} finally {
  writeFileSync(platformLock, original);
}
if (status !== 0) process.exit(status);
process.exit(run('node', ['scripts/check-module-deps.mjs']));
