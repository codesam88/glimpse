// E2E harness: builds nothing, but owns the whole runtime lifecycle.
//
//   1. reserve a free port (or use E2E_PORT)
//   2. start `vite preview` in its own process group
//   3. run verify.js against that port (E2E_BROWSER selects the engine)
//   4. always tear the server down, then sweep the port for stragglers
//
// `npm test` in e2e/ is this file, so there is exactly one command locally and
// in CI. verify.js keeps working standalone against a server you started
// yourself (`node verify.js http://127.0.0.1:4173/`).
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  findFreePort,
  waitForHttp,
  killGroup,
  waitExit,
  sweepPort,
  listenerPid,
} from './harness-lib.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '..')
const webDir = path.join(repoRoot, 'web')
const viteBin = path.join(webDir, 'node_modules', '.bin', 'vite')

if (!existsSync(viteBin)) {
  console.error(`[harness] missing ${viteBin} — run: npm --prefix web ci`)
  process.exit(1)
}
if (!existsSync(path.join(webDir, 'dist', 'index.html'))) {
  console.error('[harness] web/dist is missing — run: npm --prefix web run build')
  process.exit(1)
}

const requestedPort = Number(process.env.E2E_PORT)
const port = Number.isInteger(requestedPort) && requestedPort > 0 ? requestedPort : await findFreePort()
const url = `http://127.0.0.1:${port}/`
const browserName = process.env.E2E_BROWSER || 'chromium'

let preview = null
let cleanedUp = false

async function cleanup() {
  if (cleanedUp) return
  cleanedUp = true
  if (preview) {
    killGroup(preview.pid, 'SIGTERM')
    const exited = await waitExit(preview, 5000)
    if (!exited) {
      killGroup(preview.pid, 'SIGKILL')
      await waitExit(preview, 2000)
    }
  }
  await sweepPort(port, (message) => console.error(message))
  if (listenerPid(port) !== null) {
    console.error(`[harness] port ${port} is still in use after cleanup`)
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    await cleanup()
    process.exit(signal === 'SIGINT' ? 130 : 143)
  })
}

console.log(`[harness] preview http://127.0.0.1:${port} (${browserName})`)
preview = spawn(
  viteBin,
  ['preview', '--port', String(port), '--host', '127.0.0.1', '--strictPort'],
  {
    cwd: webDir,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env,
  },
)
let previewExited = false
preview.once('exit', () => {
  previewExited = true
})
const prefix = (chunk) => String(chunk).split('\n').filter(Boolean).map((line) => `[preview] ${line}`).join('\n')
preview.stdout.on('data', (chunk) => console.log(prefix(chunk)))
preview.stderr.on('data', (chunk) => console.error(prefix(chunk)))

let exitCode = 1
try {
  const ready = await waitForHttp(url, {
    timeoutMs: 30000,
    shouldAbort: () => previewExited,
  })
  if (!ready) {
    console.error(previewExited ? '[harness] preview exited before answering' : '[harness] preview did not start')
  } else {
    exitCode = await new Promise((resolve) => {
      const test = spawn(process.execPath, ['verify.js', url], {
        cwd: here,
        stdio: 'inherit',
        env: { ...process.env, E2E_BROWSER: browserName },
      })
      test.once('error', (err) => {
        console.error('[harness] failed to start verify.js:', err)
        resolve(1)
      })
      test.once('exit', (code) => resolve(code ?? 1))
    })
  }
} catch (err) {
  console.error('[harness]', err)
}

await cleanup()
process.exit(exitCode)
