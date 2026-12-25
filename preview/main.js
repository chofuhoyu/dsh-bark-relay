#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRelayServer } from '../src/server.js'
import { randomToken } from '../src/crypto.js'
import { scanScenarios, selectScenario } from './catalog.mjs'
import { FakeDsh } from './fake-dsh.js'
import { createPreviewGateway } from './gateway.mjs'

const PREVIEW_DIR = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(PREVIEW_DIR, '..')
const SCENARIO_ROOT = join(PREVIEW_DIR, 'scenarios')
const PACKAGE = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const USAGE = `Usage: npm run preview [-- options]

Start the real relay server with an isolated database and a fake DSH instance.

Options:
  --scenario <id>   activate one scenario from preview/scenarios
  --port <port>     control page port (default: an ephemeral port)
  --help            show this message

The control page lists scenarios. A scenario is activated only by this option
or by its explicit /__preview?scenario=<id> URL.`

function parseArgs(argv) {
  const options = { scenario: '', port: 0 }
  const args = [...argv]
  while (args.length > 0) {
    const arg = args.shift()
    if (arg === '--help' || arg === '-h') {
      console.log(USAGE)
      process.exit(0)
    }
    if (arg === '--scenario') {
      const value = args.shift()
      if (!value) throw new Error('--scenario requires a scenario id')
      options.scenario = value
      continue
    }
    if (arg === '--port') {
      const value = Number(args.shift())
      if (!Number.isInteger(value) || value < 0 || value > 65535) throw new Error('--port must be an integer from 0 to 65535')
      options.port = value
      continue
    }
    throw new Error(`unknown argument ${arg}`)
  }
  return options
}

function branchName() {
  try {
    return execFileSync('git', ['-C', ROOT, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || 'detached'
  } catch {
    return 'detached'
  }
}

function runtimeKey(branch) {
  const slug = branch.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 48) || 'detached'
  const hash = createHash('sha1').update(ROOT).digest('hex').slice(0, 8)
  return `${slug}-${hash}`
}

function assertPreviewPath(target) {
  const base = resolve(ROOT, '.preview')
  const full = resolve(target)
  if (full !== base && !full.startsWith(base + sep)) {
    throw new Error(`refusing to touch a path outside ${base}: ${full}`)
  }
  return full
}

function targetUrl(base, path) {
  if (typeof path !== 'string' || path === '') return ''
  if (/^https?:\/\//.test(path)) return path
  return `${base}${path.startsWith('/') ? path : `/${path}`}`
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (!existsSync(SCENARIO_ROOT)) throw new Error(`scenario directory not found: ${SCENARIO_ROOT}`)
  const branch = branchName()
  const taskKey = runtimeKey(branch)

  let base = ''
  let active
  let current
  const stopCurrent = async () => {
    const running = current
    current = undefined
    if (!running) return
    try { await running.fakeDsh.close() } catch {}
    try { await running.app.close() } catch {}
  }

  const controller = {
    meta: () => ({
      branch,
      version: PACKAGE.version,
      root: ROOT,
      scenarioRoot: SCENARIO_ROOT,
    }),
    scan: () => scanScenarios(SCENARIO_ROOT),
    getActive: () => active,
    setActive: (value) => { active = value },
    getUpstream: () => active?.upstreamOrigin
      ? { origin: active.upstreamOrigin, sessionToken: active.sessionToken }
      : undefined,
    async activate(id, { restart = false } = {}) {
      const scenario = selectScenario(SCENARIO_ROOT, id)
      await stopCurrent()
      if (restart) active = undefined
      active = { scenarioId: id, starting: true }
      const runtimeDir = assertPreviewPath(join(ROOT, '.preview', taskKey, id))
      rmSync(runtimeDir, { recursive: true, force: true })
      const dataDir = join(runtimeDir, 'data')
      mkdirSync(dataDir, { recursive: true })

      let fakeDsh
      let app
      try {
        app = createRelayServer({ dataDir, publicDir: join(ROOT, 'public'), port: 0, host: '127.0.0.1' })
        const listening = await app.listen()
        const upstreamOrigin = `http://127.0.0.1:${listening.port}`
        const store = app.store
        store.ensureAdminAccount('chofu')
        // The real UI treats "no passkeys" as first-run setup, even with a
        // valid admin session. Seed a preview-only credential so the preview
        // opens the workbench instead of the setup screen; login is bypassed
        // by the gateway and this credential is never used to authenticate.
        if (!store.hasAdminPasskeys()) {
          store.addAdminPasskey({
            id: 'preview-passkey',
            publicKey: Buffer.from('preview-passkey-public-key').toString('base64url'),
            transports: ['internal'],
            name: 'Preview passkey',
            deviceType: 'singleDevice',
            backedUp: false,
          })
        }
        const session = store.createAdminSession({
          csrf: randomToken(24),
          ip: '127.0.0.1',
          userAgent: 'dsh-relay-server preview',
          idleMs: 30 * 24 * 60 * 60 * 1000,
          absoluteMs: 90 * 24 * 60 * 60 * 1000,
        })
        store.setSetting('public_url', base)
        const enrollment = store.createEnrollmentKey({ label: 'Preview DSH', ttlMs: 60 * 60 * 1000 })
        fakeDsh = new FakeDsh({
          origin: upstreamOrigin,
          enrollmentCode: enrollment.secret,
          label: 'Preview DSH',
          pluginVersion: '0.8.0',
          dshVersion: `preview-${PACKAGE.version}`,
        })
        await fakeDsh.enroll()
        await fakeDsh.connect()
        current = { app, fakeDsh, runtimeDir }

        const targets = []
        const preview = {
          baseUrl: base,
          upstreamOrigin,
          target: (label, path) => {
            targets.push({ label: String(label), path: String(path) })
            return targets[targets.length - 1]
          },
          readFile: file => readFileSync(join(scenario.dir, file)),
          readJson: file => JSON.parse(readFileSync(join(scenario.dir, file), 'utf8')),
          log: message => console.log(`[preview] ${message}`),
        }
        const module = await import(`${pathToFileURL(scenario.entryPath).href}?preview=${Date.now()}`)
        const setup = typeof module.setup === 'function' ? module.setup : module.default
        if (typeof setup !== 'function') throw new Error(`scenario ${id} has no setup function`)
        const result = await setup({
          preview,
          fakeDsh,
          store,
          app,
          runtimeDir,
          scenarioDir: scenario.dir,
          manifest: scenario.manifest,
        }) ?? {}
        if (Array.isArray(result.targets)) {
          for (const item of result.targets) {
            if (item && typeof item.path === 'string') {
              preview.target(item.label ?? '打开', item.path)
            }
          }
        }
        if (fakeDsh.view) fakeDsh.pushView()
        active = {
          scenarioId: id,
          upstreamOrigin,
          sessionToken: session.token,
          targets,
          warning: result.warning,
          runtimeDir,
        }
        console.log(`[preview] scenario: ${id}`)
        for (const target of active.targets) {
          console.log(`[preview] target: ${target.label} ${targetUrl(base, target.path)}`)
        }
        return active
      } catch (error) {
        if (fakeDsh) {
          try { await fakeDsh.close() } catch {}
        }
        if (app) {
          try { await app.close() } catch {}
        }
        current = undefined
        active = {
          scenarioId: id,
          error: error instanceof Error ? error.message : String(error),
        }
        throw error
      }
    },
  }

  const gateway = createPreviewGateway({ controller })
  const address = await gateway.listen('127.0.0.1', options.port)
  base = `http://${address.host}:${address.port}`
  const control = options.scenario
    ? `${base}/__preview?scenario=${encodeURIComponent(options.scenario)}`
    : `${base}/__preview`
  console.log(`[preview] version: ${PACKAGE.version}`)
  console.log(`[preview] scenario library: ${SCENARIO_ROOT}`)

  if (options.scenario) {
    try {
      await controller.activate(options.scenario)
    } catch (error) {
      console.error(`[preview] failed: ${error instanceof Error ? error.message : String(error)}`)
      await stopCurrent()
      await gateway.close()
      process.exitCode = 1
      return
    }
    console.log(`[preview] control: ${control}`)
  } else {
    console.log(`[preview] control: ${control}`)
    console.log('[preview] no scenario selected; choose one on the control page')
  }

  let closing = false
  const shutdown = async () => {
    if (closing) return
    closing = true
    try { await stopCurrent() } catch {}
    try { await gateway.close() } catch {}
    process.exit(0)
  }
  process.on('SIGINT', () => { void shutdown() })
  process.on('SIGTERM', () => { void shutdown() })
}

main().catch((error) => {
  console.error(`[preview] ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  process.exitCode = 1
})
