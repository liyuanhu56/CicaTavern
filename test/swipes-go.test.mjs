// /swipes-go N (SillyTavern's 1-based swipe jump): a card's opener falls back to it when it cannot
// switch the swipe itself (绝区零绳网 1.4). Held to the three places that must know the name and to
// the runner's dispatch, so a card calling it is no longer told the app has no such command.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { isBuiltInCommand } from '../web/shared/slash-names.js'
import { SLASH_NEEDS } from '../web/shared/th-api.js'
import { runScript } from '../web/stscript.js'

const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')

test('swipes-go is known: named in the built-in list, given a need, handled in the page', () => {
  assert.ok(isBuiltInCommand('swipes-go'))
  assert.equal(SLASH_NEEDS['swipes-go'], 'messages')
  assert.ok(/case 'swipes-go':/.test(app))
})

/** Runs one line of STscript as a frame does, recording what reaches the page. */
async function dispatch(line) {
  const calls = []
  const unknown = []
  await runScript(line, {
    stopped: () => false,
    registered: () => undefined,
    getVar: () => undefined,
    setVar: () => {},
    deleteVar: () => {},
    getGlobal: async () => undefined,
    setGlobal: async () => {},
    deleteGlobal: async () => {},
    macro: () => undefined,
    toast: () => {},
    sleep: async () => {},
    unknown: name => {
      unknown.push(name)
      return ''
    },
    command: async (name, { text }) => {
      calls.push([name, text])
      return ''
    },
  })
  return { calls, unknown }
}

test('/swipes-go 2 reaches the page as swipes-go with "2" and is never an unknown command', async () => {
  const { calls, unknown } = await dispatch('/swipes-go 2')
  assert.deepEqual(unknown, [])
  assert.deepEqual(calls, [['swipes-go', '2']])
})

test('the number stays as the card wrote it (1-based, from targetIdx + 1)', async () => {
  for (const n of ['1', '2', '35']) {
    const { calls } = await dispatch(`/swipes-go ${n}`)
    assert.deepEqual(calls, [['swipes-go', n]])
  }
})

test('the frame handler the command reaches is defined on frameHandlers', () => {
  const frameHandlers = app.slice(app.indexOf('const frameHandlers = {'), app.indexOf('// A card frame\'s own event'))
  assert.ok(/^\s*opening: async \(index, text, context = \{\}\) =>/m.test(frameHandlers), 'frameHandlers.opening must exist: /swipes-go calls it')
  const slash = app.slice(app.indexOf("case 'swipes-go':"), app.indexOf('// The model, as Tavern Helper'))
  assert.ok(/await frameHandlers\.opening\(ask - 1, undefined, context\)/.test(slash))
})
