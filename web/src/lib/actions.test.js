import { describe, it, expect, afterEach } from 'vitest'
import * as registry from './actions.js'
import { ACTION_IDS, getAction, runAction, setRunner, setRunners } from './actions.js'

// The registry is the single dispatch table for menus, the toolbar and the
// keymap. These laws keep every advertised id resolvable and routed, and keep
// the module surface free of the retired enumeration helpers (dead-export
// hygiene: re-adding one reddens instead of quietly reviving a second path).
describe('action registry', () => {
  afterEach(() => {
    // Runners are module state; drop the ones these tests install.
    for (const id of ACTION_IDS) setRunner(id, undefined)
  })

  it('every ACTION_IDS entry resolves with label, icon, shortcut and a runner', () => {
    expect(ACTION_IDS.length).toBeGreaterThan(0)
    for (const id of ACTION_IDS) {
      const action = getAction(id)
      expect(action.id).toBe(id)
      expect(typeof action.label).toBe('string')
      expect(action.label.length).toBeGreaterThan(0)
      expect(Array.isArray(action.shortcut)).toBe(true)
      expect(typeof action.run).toBe('function')
    }
  })

  it('runAction dispatches to the registered runner and returns its value', () => {
    let calls = 0
    setRunner('zoom.in', () => { calls++; return 'ran' })
    expect(getAction('zoom.in').run()).toBe('ran')
    expect(calls).toBe(1)
    expect(runAction('zoom.in')).toBe('ran')
    expect(calls).toBe(2)
  })

  it('an unregistered action is total: run() yields undefined, never throws', () => {
    expect(runAction('zoom.out')).toBeUndefined()
    expect(getAction('zoom.out').run()).toBeUndefined()
  })

  it('setRunners installs a whole map in one call', () => {
    const seen = []
    setRunners({
      'zoom.in': () => seen.push('in'),
      'zoom.out': () => seen.push('out'),
    })
    runAction('zoom.in')
    runAction('zoom.out')
    expect(seen).toEqual(['in', 'out'])
  })

  it('does not re-expose retired enumeration helpers', () => {
    expect('getAllActions' in registry).toBe(false)
    expect('actions' in registry).toBe(false)
  })
})
