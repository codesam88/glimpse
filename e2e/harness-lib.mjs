// Process/port helpers for the e2e harness. Kept separate from harness.mjs so
// the cleanup behaviour can be tested without launching the app.
import { execFileSync } from 'node:child_process'
import net from 'node:net'

/**
 * Reserve-and-release a free port. There is an inherent race between release
 * and use; `vite --strictPort` turns a lost race into a loud startup failure
 * instead of silently serving on a different port.
 * @param {string} [host]
 * @returns {Promise<number>}
 */
export function findFreePort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.once('error', reject)
    srv.listen(0, host, () => {
      const address = srv.address()
      const port = typeof address === 'object' && address ? address.port : 0
      srv.close(() => resolve(port))
    })
  })
}

/**
 * Poll until the server answers or the deadline passes.
 * @param {string} url
 * @param {{ timeoutMs?: number, intervalMs?: number, shouldAbort?: () => boolean }} [options]
 * @returns {Promise<boolean>}
 */
export async function waitForHttp(url, { timeoutMs = 30000, intervalMs = 150, shouldAbort } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (shouldAbort?.()) return false
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(Math.min(2000, intervalMs * 10)) })
      if (res.ok) return true
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  return false
}

/**
 * Signal the whole process group first, falling back to the process itself.
 * @param {number | undefined} pid
 * @param {NodeJS.Signals | number} signal
 */
export function killGroup(pid, signal = 'SIGTERM') {
  if (!pid) return
  try {
    process.kill(-pid, signal)
  } catch {
    try {
      process.kill(pid, signal)
    } catch {
      // already gone
    }
  }
}

/**
 * @param {import('node:child_process').ChildProcess} child
 * @param {number} timeoutMs
 * @returns {Promise<boolean>} true when the process exited
 */
export function waitExit(child, timeoutMs = 5000) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true)
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs)
    child.once('exit', () => {
      clearTimeout(timer)
      resolve(true)
    })
  })
}

/**
 * PID listening on `port`, via `ss`. Returns null when nothing listens (or
 * when `ss` is unavailable — CI images all have iproute2).
 * @param {number} port
 * @returns {number | null}
 */
export function listenerPid(port) {
  try {
    const out = execFileSync('ss', ['-ltnp', `sport = :${port}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const match = out.match(/pid=(\d+)/)
    return match ? Number(match[1]) : null
  } catch {
    return null
  }
}

/**
 * Kill anything still holding `port`. Used after the managed preview process
 * is gone: an orphaned child that escaped the process group must not survive
 * the harness.
 * @param {number} port
 * @param {(message: string) => void} [log]
 * @returns {Promise<number | null>} the PID that was swept, if any
 */
export async function sweepPort(port, log = () => {}) {
  const pid = listenerPid(port)
  if (!pid) return null
  log(`[harness] killing straggler pid ${pid} on port ${port}`)
  try {
    process.kill(pid, 'SIGKILL')
  } catch {
    return null
  }
  for (let i = 0; i < 50; i++) {
    if (listenerPid(port) === null) break
    await new Promise((r) => setTimeout(r, 100))
  }
  return pid
}

/**
 * @param {number} port
 * @param {string} [host]
 * @returns {Promise<boolean>}
 */
export function canConnect(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host })
    socket.setTimeout(500)
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
    socket.once('timeout', () => {
      socket.destroy()
      resolve(false)
    })
  })
}
