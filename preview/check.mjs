#!/usr/bin/env node

import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { scanScenarios } from './catalog.mjs'

const PREVIEW_DIR = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(PREVIEW_DIR, '..')
const { scenarios, problems } = scanScenarios(join(PREVIEW_DIR, 'scenarios'))

let failed = false
for (const problem of problems) {
  console.error(`preview:check: scenario ${problem.id}: ${problem.message}`)
  failed = true
}

const dockerignore = readFileSync(join(ROOT, '.dockerignore'), 'utf8')
if (!dockerignore.split(/\r?\n/).some(line => line.trim() === 'preview')) {
  console.error('preview:check: .dockerignore must exclude preview')
  failed = true
}
const dockerfile = readFileSync(join(ROOT, 'Dockerfile'), 'utf8')
if (/COPY\s+[^\n]*\bpreview\b/.test(dockerfile)) {
  console.error('preview:check: Dockerfile must not copy preview into the production image')
  failed = true
}
const server = readFileSync(join(ROOT, 'src', 'server.js'), 'utf8')
if (/from\s+['"][^'"]*preview|import\s*\(\s*['"][^'"]*preview/.test(server)) {
  console.error('preview:check: src/server.js must not import preview code')
  failed = true
}

if (failed) process.exitCode = 1
else console.log(`${scenarios.length} preview scenario(s) valid; production excludes preview`)
