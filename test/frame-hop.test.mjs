// The loader hop of the cards (「装到 SillyTavern 的页面上去」) must land once: on SillyTavern's own page a copy reads
// window.parent === window and stays; here it reads the stand-in parent, and would hop for ever (原著指导 2026-12: its
// chat persistence hopped by a script element, its installer by parent.Function, and each made another copy of itself).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { frame } from './frame-vm.mjs'

const HOPPER = `window.__hop = (window.__hop || 0) + 1`

test('a hop by parent.Function installs once, on the stand-in itself', () => {
  const f = frame()
  const out = f.eval(`(function installThing() {
    const host = window.parent?.SillyTavern ? window.parent : window;
    if (host !== window) { new host.Function('return (' + installThing.toString() + ')();')(); return; }
    ${HOPPER}
  })()`)
  assert.equal(out?.threw, undefined)
  assert.equal(f.eval('window.__hop'), 1)
})

test('a hop by a script element through the stand-in document installs once', () => {
  const f = frame()
  const out = f.eval(`(function installThing() {
    'use strict';
    const host = window.parent && window.parent.SillyTavern ? window.parent : window;
    if (host !== window) {
      const script = host.document.createElement('script');
      script.textContent = '(' + installThing.toString() + ')();';
      host.document.head.appendChild(script); script.remove(); return;
    }
    ${HOPPER}
  })()`)
  assert.equal(out?.threw, undefined)
  assert.equal(f.eval('window.__hop'), 1)
})

test('a script element made through the stand-in document runs once, not again as raw code', () => {
  const f = frame()
  const out = f.eval(`
    const script = window.parent.document.createElement('script');
    script.textContent = ${JSON.stringify(HOPPER)};
    window.parent.document.head.appendChild(script);
    window.parent.document.head.appendChild(script);
    ''
  `)
  assert.equal(out?.threw, undefined)
  // Both appends told the hop (the second ran the code it held no more), and the element went in empty: the browser
  // runs nothing of it by itself.
  assert.equal(f.eval('window.__hop'), 1)
})
