#!/usr/bin/env node
import { join, resolve } from 'node:path'
import { Store } from './db.js'
import { normalizeCode } from './crypto.js'

const command = process.argv[2] || 'help'
const dataDir = resolve(process.env.DATA_DIR || join(process.cwd(), 'data'))
const store = new Store(dataDir)
const publicBase = (store.getSetting('public_url') || 'https://bark.ryohai.fun').replace(/\/+$/, '')

try {
  if (command === 'bootstrap') {
    if (store.getAdmin()) {
      console.log('Administrator is already initialized. Use "reset-admin" only for recovery.')
    } else {
      console.log(`Open ${publicBase}/ and enter this one-time setup code:`)
      console.log(`  ${store.getMeta('bootstrap_code')}`)
      console.log('The code becomes invalid after the administrator is created.')
    }
  } else if (command === 'reset-admin') {
    const code = store.resetAdminForBootstrap()
    console.log('Administrator credentials and all admin sessions were reset.')
    console.log(`Open ${publicBase}/ and enter this one-time setup code:`)
    console.log(`  ${code}`)
    console.log('Existing DSH instances and session links were not changed.')
  } else if (command === 'check-code') {
    const code = store.getMeta('bootstrap_code')
    if (!code) console.log('No bootstrap code is pending.')
    else console.log(normalizeCode(code))
  } else if (command === 'status') {
    const admin = store.getAdmin()
    const instances = store.listInstances()
    const links = store.listLinks()
    console.log(JSON.stringify({
      initialized: Boolean(admin), totpEnabled: admin?.totp_enabled === 1,
      instances: instances.length, linkedSessions: links.length,
      database: store.databaseInfo(),
    }, null, 2))
  } else {
    console.log('Usage: npm run cli -- <bootstrap|reset-admin|status>')
    process.exitCode = command === 'help' ? 0 : 1
  }
} finally {
  store.close()
}
