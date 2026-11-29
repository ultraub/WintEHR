#!/usr/bin/env node
/**
 * Module dependency check (docs/MODULES.md, "Module dependencies").
 *
 * scripts/sync-modules.py validates what a composed module DECLARES in its
 * package.json. This checks what `npm install` then actually PRODUCED, which
 * is where a version conflict shows:
 *
 *   - every declared dependency is installed and resolvable from the module;
 *   - npm finds the module's whole dependency tree intact (`npm ls`): a
 *     package deeper in the tree that is missing, or present only in a
 *     version the module cannot use, fails here instead of at build time;
 *   - no second copy of a host-owned library (React, MUI, Emotion, the
 *     router) was installed for a module — a hard failure, it breaks the app;
 *   - each peerDependency range is satisfied by the version the host has;
 *   - any other package installed twice (module and platform want versions
 *     that do not overlap) is listed. That works, but it ships both copies.
 *
 *   node scripts/check-module-deps.mjs          check, exit 1 on a failure
 *   node scripts/check-module-deps.mjs --json   machine-readable report
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const frontend = join(dirname(fileURLToPath(import.meta.url)), '..');
const modulesDir = join(frontend, 'src', 'modules');
const hostRequire = createRequire(join(frontend, 'package.json'));

const HOST_SINGLETONS = [
  'react', 'react-dom', 'react-router-dom',
  '@mui/material', '@mui/icons-material', '@mui/x-date-pickers',
  '@emotion/react', '@emotion/styled',
];

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

/** Directory of the package `name` as seen from `fromDir`, walking up node_modules like Node does. */
const findPackage = (name, fromDir) => {
  for (let dir = fromDir; ; dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return candidate;
    if (dir === dirname(dir)) return null;
  }
};

/** Packages installed inside a module's own node_modules (npm nests only what it could not share). */
const nestedPackages = (moduleDir) => {
  const root = join(moduleDir, 'node_modules');
  if (!existsSync(root)) return [];
  const names = [];
  for (const entry of readdirSync(root)) {
    if (entry.startsWith('.')) continue;
    if (entry.startsWith('@')) {
      for (const scoped of readdirSync(join(root, entry))) names.push(`${entry}/${scoped}`);
    } else names.push(entry);
  }
  return names.filter((name) => existsSync(join(root, name, 'package.json')));
};

let semver = null;
try {
  semver = hostRequire('semver');
} catch {
  // Present in every npm install today; without it the range checks are skipped, loudly.
}

const report = [];
const failures = [];

for (const key of readdirSync(modulesDir)) {
  const moduleDir = join(modulesDir, key);
  const pkgPath = join(moduleDir, 'package.json');
  if (!statSync(moduleDir).isDirectory() || !existsSync(pkgPath)) continue;
  const pkg = readJson(pkgPath);
  const entry = { key, name: pkg.name, installed: {}, peers: {}, duplicated: [] };

  for (const [name, range] of Object.entries(pkg.dependencies || {})) {
    const dir = findPackage(name, moduleDir);
    if (!dir) {
      failures.push(`${key}: declared dependency ${name} (${range}) is not installed — run \`npm install --legacy-peer-deps\` in frontend/`);
      continue;
    }
    entry.installed[name] = { range, version: readJson(join(dir, 'package.json')).version, location: relative(frontend, dir) };
  }

  for (const [name, range] of Object.entries(pkg.peerDependencies || {})) {
    const dir = findPackage(name, frontend);
    const version = dir ? readJson(join(dir, 'package.json')).version : null;
    entry.peers[name] = { range, hostVersion: version };
    if (!version) failures.push(`${key}: expects the host to provide ${name} (${range}), which is not installed`);
    else if (semver && !semver.satisfies(version, range, { includePrerelease: true })) {
      failures.push(`${key}: needs ${name} ${range} but the host has ${version}`);
    }
  }

  // The authoritative check of the installed tree for this workspace. Peer
  // and optional findings are npm's own business here: peers are checked
  // above against the host, optional packages may legitimately be absent.
  const listed = spawnSync('npm', ['ls', '-w', pkg.name, '--all', '--json', '--legacy-peer-deps'], { cwd: frontend, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  let problems = [];
  try {
    problems = JSON.parse(listed.stdout).problems || [];
  } catch {
    failures.push(`${key}: could not read the installed tree (npm ls). Run \`npm run modules:install\` in frontend/`);
  }
  for (const problem of problems) {
    if (!/^(missing|invalid):/.test(problem) || /peer dep|optional/i.test(problem)) continue;
    failures.push(`${key}: ${problem.replace(frontend + '/', '')} — run \`npm run modules:install\` in frontend/`);
  }

  for (const name of nestedPackages(moduleDir)) {
    const own = readJson(join(moduleDir, 'node_modules', name, 'package.json')).version;
    const hostDir = findPackage(name, frontend);
    const host = hostDir ? readJson(join(hostDir, 'package.json')).version : null;
    if (HOST_SINGLETONS.includes(name)) {
      failures.push(`${key}: a second copy of ${name} was installed for this module (${own}; the host has ${host}). Declare it under peerDependencies with a range the host satisfies.`);
    } else if (host) {
      entry.duplicated.push({ name, moduleVersion: own, hostVersion: host });
    }
  }
  report.push(entry);
}

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ modules: report, failures }, null, 2));
} else {
  if (!report.length) console.log('module dependencies: no module declares packages');
  for (const entry of report) {
    console.log(`module dependencies: ${entry.key} (${entry.name})`);
    for (const [name, info] of Object.entries(entry.installed)) console.log(`  ${name} ${info.range} -> ${info.version}  [${info.location}]`);
    for (const [name, info] of Object.entries(entry.peers)) console.log(`  from host: ${name} ${info.range} -> ${info.hostVersion ?? 'MISSING'}`);
    for (const dup of entry.duplicated) console.log(`  installed twice: ${dup.name} (module ${dup.moduleVersion}, platform ${dup.hostVersion})`);
  }
  if (!semver) console.log('module dependencies: `semver` not found; peer range checks were skipped');
  for (const failure of failures) console.error(`module dependencies: FAIL ${failure}`);
}
process.exit(failures.length ? 1 : 0);
