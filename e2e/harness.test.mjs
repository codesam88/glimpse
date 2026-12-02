// The harness is the only thing standing between a failing test and a
// leftover preview server, so its cleanup behaviour is tested directly.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import {
  findFreePort,
  waitForHttp,
  killGroup,
  waitExit,
  listenerPid,
  sweepPort,
  canConnect,
} from './harness-lib.mjs'

const serverScript = "const http=require('http');http.createServer((q,s)=>s.end('ok')).listen(Number(process.argv[1]),'127.0.0.1')"

test('findFreePort hands out a port nothing is listening on', async () => {
  const port = await findFreePort()
  assert.ok(port > 0)
  assert.equal(listenerPid(port), null)
  assert.equal(await canConnect(port), false)
})

test('sweepPort kills a straggler holding the port', async (t) => {
  const port = await findFreePort()
  const child = spawn(process.execPath, ['-e', serverScript, String(port)], {
    detached: true,
    stdio: 'ignore',
  })
  t.after(async () => {
    killGroup(child.pid, 'SIGKILL')
    await waitExit(child, 2000)
  })

  assert.equal(await waitForHttp(`http://127.0.0.1:${port}/`, { timeoutMs: 10000 }), true)
  const pid = listenerPid(port)
  assert.ok(pid, 'expected a listener pid')

  const swept = await sweepPort(port)
  assert.equal(swept, pid)
  await waitExit(child, 5000)
  assert.equal(listenerPid(port), null)
  assert.equal(await canConnect(port), false)
})

test('sweepPort is a no-op when the port is free', async () => {
  const port = await findFreePort()
  assert.equal(await sweepPort(port), null)
})
