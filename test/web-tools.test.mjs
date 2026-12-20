// 联网 the app does itself (server/tools/web.mjs): Bing's RSS read as results, a page read as text, the search and
// the browser as tools of a turn, and a chat whose model has no search of its own searching through the app.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { normalizeCard } from '../server/cards.mjs'
import { activePath, createChat } from '../server/chats.mjs'
import { createEngine } from '../server/engine.mjs'
import { normalizeProvider } from '../server/providers.mjs'
import { createStore } from '../server/store.mjs'
import { toolCall } from '../server/tools/calls.mjs'
import { createWebSearchTool, htmlToText, MAX_SEARCHES, openWebPage, parseBingRss, searchText, searchWeb } from '../server/tools/web.mjs'

const RSS = `<?xml version="1.0" encoding="utf-8" ?>
<rss version="2.0"><channel><title>必应：东京 天气</title>
<item><title>东京天气预报</title><link>https://weather.example/tokyo</link><description>&lt;b&gt;今天&lt;/b&gt;下雪，最高 2℃&amp;nbsp;</description></item>
<item><title><![CDATA[东京 · 新闻]]></title><link>https://news.example/snow</link><description>都心积雪 3 厘米</description></item>
<item><title>bad</title><link>javascript:alert(1)</link><description>不该被收下</description></item>
</channel></rss>`

test('Bing’s results: title, url and text, http(s) only, entities decoded', () => {
  const results = parseBingRss(RSS)
  assert.deepEqual(results, [
    { title: '东京天气预报', url: 'https://weather.example/tokyo', snippet: '今天 下雪，最高 2℃' },
    { title: '东京 · 新闻', url: 'https://news.example/snow', snippet: '都心积雪 3 厘米' },
  ])
  const said = searchText('东京 天气', results)
  assert.match(said, /1\. 东京天气预报（weather\.example）/)
  assert.match(said, /https:\/\/news\.example\/snow/)
  assert.match(searchText('没有', []), /没有搜到「没有」/)
})

test('a page read as text: scripts, styles and navigation dropped, breaks kept, entities decoded', () => {
  const page = htmlToText(`<html><head><title>东京 &amp; 雪</title><style>p{color:red}</style></head>
    <body><nav>首页 | 新闻</nav><script>var a = '<p>不看这个</p>'</script>
    <article><h1>下雪了</h1><p>街道很安静。</p><p>有人说：&quot;早点回去&quot;。</p><ul><li>一</li><li>二</li></ul></article>
    <footer>© 2026</footer></body></html>`)
  assert.equal(page.title, '东京 & 雪')
  assert.doesNotMatch(page.text, /color:red|var a|首页|© 2026/)
  assert.match(page.text, /下雪了\n街道很安静。\n有人说："早点回去"。\n一\n二/)
})

test('the search and the browser as tools of a turn: results, a page, and their limits', async t => {
  const pages = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/rss+xml; charset=utf-8' })
    res.end(RSS)
  })
  await new Promise(resolve => pages.listen(0, '127.0.0.1', resolve))
  t.after(() => pages.close())
  const baseURL = `http://127.0.0.1:${pages.address().port}/search`
  assert.equal((await searchWeb('东京 天气', { baseURL })).length, 2)

  const tool = createWebSearchTool({ baseURL })
  const call = text => toolCall(text, tool.names)
  assert.deepEqual(tool.defs.map(def => def.name), ['web_search', 'web_open'])
  assert.match(tool.section(false), /<tool name="web_search" query="搜索词"\/>/)
  assert.match(tool.section(true), /web_open/)
  const found = await tool.step(call('<tool name="web_search" query="东京 天气"/>'))
  assert.equal(found.ok, true)
  assert.match(found.text, /东京天气预报/)
  assert.deepEqual(tool.result(), { count: 1, queries: ['东京 天气'], sources: [{ url: 'https://weather.example/tokyo', title: '东京天气预报' }, { url: 'https://news.example/snow', title: '东京 · 新闻' }] })
  // The same search again is a search again; past the limit, none.
  for (let i = 1; i < MAX_SEARCHES; i++) await tool.step(call('<tool name="web_search" query="x"/>'))
  const tooMany = await tool.step(call('<tool name="web_search" query="y"/>'))
  assert.equal(tooMany.ok, false)
  assert.match(tooMany.text, new RegExp(`已经搜了 ${MAX_SEARCHES} 次`))

  // This machine or the local network is not a page to open; a search that fails says why in words.
  const local = await tool.step(call(`<tool name="web_open" url="http://127.0.0.1:${pages.address().port}/"/>`))
  assert.equal(local.ok, false)
  assert.match(local.text, /本机或局域网/)
  const bad = await tool.step(call('<tool name="web_open" url="ftp://example.com/a"/>'))
  assert.equal(bad.ok, false)
  assert.match(bad.text, /http 或 https/)
  const empty = await tool.step(call('<tool name="web_search"/>'))
  assert.equal(empty.ok, false)
  assert.match(empty.text, /要写 query/)
})

test('a page that does not answer is told in a few words, not thrown', async t => {
  const nothing = createServer((req, res) => {
    res.writeHead(500)
    res.end('boom')
  })
  await new Promise(resolve => nothing.listen(0, '127.0.0.1', resolve))
  t.after(() => nothing.close())
  const error = await openWebPage(`http://127.0.0.1:${nothing.address().port}/`).catch(e => e)
  assert.match(String(error.message), /本机或局域网|网页返回了 500/)
})

/** A model whose provider has no search of its own: asked with the app's tools, searching when the story calls for it. */
async function story(t, { searchable = true } = {}) {
  const sent = []
  const model = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const request = JSON.parse(body)
    sent.push(request)
    // The first call: a search written as text (as a relay model does it); after its result: the story.
    const reply = sent.length === 1 && searchable ? '让我查一下。\n<tool name="web_search" query="东京 天气"/>' : '她抬头看了眼窗外：「听说今天下雪了。」'
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: reply }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10 } }))
  })
  const search = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/rss+xml; charset=utf-8' })
    res.end(RSS)
  })
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve))
  await new Promise(resolve => search.listen(0, '127.0.0.1', resolve))
  const root = await mkdtemp(path.join(tmpdir(), 'cica-web-'))
  t.after(async () => {
    model.closeAllConnections()
    search.closeAllConnections()
    await new Promise(resolve => model.close(resolve))
    await new Promise(resolve => search.close(resolve))
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  })
  const store = createStore(root)
  await store.init()
  const card = normalizeCard({ spec: 'chara_card_v2', data: { name: '小雨', first_mes: '欢迎光临～' } })
  await store.saveCard(card)
  const provider = normalizeProvider({
    name: 'C',
    api: 'openai-completions',
    baseURL: `http://127.0.0.1:${model.address().port}/v1`,
    apiKey: 'sk-test',
    models: [{ id: 'm' }],
    proxy: 'direct',
    stream: false,
  })
  await store.saveProviders([provider])
  await store.saveSettings({ model: `${provider.id}/m`, subscription: 'off' })
  const engine = createEngine(store, { proxy: null }, null, { web: { baseURL: `http://127.0.0.1:${search.address().port}/search` } })
  const chat = await createChat(store, card.id)
  const saved = await store.getChat(chat.id)
  saved.webSearch = true
  await store.saveChat(saved)
  const turn = async input => engine.runTurn(chat.id, { parentId: activePath(await store.getChat(chat.id)).at(-1).id, input }, () => {})
  return { sent, turn, store, chat }
}

test('a chat whose model has no search of its own: the app searches, the turn says so, the reply keeps the sources', async t => {
  const { sent, turn, store, chat } = await story(t)
  const { chat: view } = await turn('外面下雪了吗')
  assert.deepEqual(sent[0].tools.map(tool => tool.function.name), ['web_search', 'web_open'])
  assert.match(sent[0].messages[0].content, /联网搜索/)
  // The turn's message says it may search (and how), so a model that only writes text can do it too.
  assert.match(sent[0].messages.at(-1).content, /<联网搜索>[\s\S]*web_search/)
  // Its result went back to the model as a tool result, the story came on.
  const after = JSON.stringify(sent[1].messages)
  assert.match(after, /东京天气预报/)
  const node = activePath(view).at(-1)
  assert.equal(node.text, '她抬头看了眼窗外：「听说今天下雪了。」')
  assert.deepEqual(node.steps.map(step => [step.name, step.ok]), [['web_search', true]])
  assert.deepEqual(node.search.queries, ['东京 天气'])
  assert.deepEqual(node.search.sources.map(source => source.url), ['https://weather.example/tokyo', 'https://news.example/snow'])
  assert.doesNotMatch(node.text, /^让我查一下/)

  // Off: neither the tools nor the note, and the searched turn before it no longer says it may search.
  const off = await store.getChat(chat.id)
  off.webSearch = false
  await store.saveChat(off)
  await turn('好吧')
  assert.equal(sent.at(-1).tools, undefined)
  assert.doesNotMatch(sent.at(-1).messages.at(-1).content, /<联网搜索>/)
  assert.doesNotMatch(JSON.stringify(sent.at(-1).messages.slice(0, -1)), /<联网搜索>/)
})

test('a story that needs no search: no call, no step, no sources', async t => {
  const { sent, turn } = await story(t, { searchable: false })
  const { chat: view } = await turn('她今天心情好吗')
  assert.equal(activePath(view).at(-1).search, undefined)
  assert.equal(activePath(view).at(-1).steps, undefined)
  assert.match(sent[0].messages.at(-1).content, /<联网搜索>/)
})
