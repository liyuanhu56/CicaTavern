import test from 'node:test'
import assert from 'node:assert/strict'

import { segments } from '../web/render.js'

// 整页界面自己的脚本里写着 ```（比如给模型看的说明带例子块）时，第一个围栏收尾会把 <script> 留成开着：
// 楼层的浏览器把后面整页当脚本文本，界面一片空白。围栏要伸到脚本标签配平的那一道（web/render.js segments）。
test('an html page whose own script holds a ``` closes at the fence that balances its script tags', () => {
  const text = [
    '```html',
    '<!DOCTYPE html>',
    '<html><head><style>b{color:red}</style></head>',
    '<script>',
    "var GUIDE = '照这样写：\\n\\n```\\n【开局】\\n天数：第一天\\n```\\n\\n别的说明';",
    'function go() {}',
    '</script>',
    '</body></html>',
    '```',
    '页外的话',
  ].join('\n')
  const parts = segments(text)
  assert.deepEqual(parts.map(part => part.kind), ['html', 'story'])
  assert.equal(parts[0].body.includes('</body></html>'), true)
  assert.equal(parts[0].body.includes('【开局】'), true)
  assert.equal(((parts[0].body.match(/<script\b/gi) ?? []).length - (parts[0].body.match(/<\/script>/gi) ?? []).length), 0)
})

test('a page whose script never balances keeps its first closing fence', () => {
  const parts = segments('```html\n<script>var a = 1;\n```\nrest of the page\n```\ntail')
  assert.deepEqual(parts.map(part => part.kind), ['html', 'story'])
  assert.equal(parts[0].body, '<script>var a = 1;\n')
})

test('a lang-marked block whose script text balances is a page of its own, as before', () => {
  const parts = segments('```js\nconst s = "<script>x</script>"\n```\nend')
  assert.deepEqual(parts.map(part => part.kind), ['html', 'story'])
  assert.equal(parts[0].body, 'const s = "<script>x</script>"\n')
})

test('a fence after a stretched page is still its own part', () => {
  const text = [
    '```html',
    '<script>',
    "var G = '```';",
    '</script>',
    '```',
    'after ```js\ncode\n``` tail',
  ].join('\n')
  const parts = segments(text)
  assert.deepEqual(parts.map(part => part.kind), ['html', 'story', 'code', 'story'])
  assert.equal(parts[1].body.trim(), 'after')
  assert.equal(parts[2].body, 'code\n')
})
