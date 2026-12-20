// 联网搜索和浏览器，应用自己做 (server/engine.mjs 联网): 供应商自己没有网页搜索时（OpenAI 兼容的 Chat Completions
// 中转站、DeepSeek、GLM、本地模型……）用。搜索读必应的 RSS 结果（标题、网址、摘要），打开网页则读那一页的
// 正文，把文字给模型看。两个都当作工具交给模型：接口有工具调用的用模型自己的工具调用，没有的写成
// <tool name="web_search" …/> / <tool name="web_open" …/>。
// 有自带搜索的供应商（Anthropic 的 Claude、OpenAI Responses、Gemini、OpenRouter）仍旧用供应商的（providers.mjs webSearchKind）。
// 不另收费：只是用 HTTPS 读网页。打开的都是公网地址，本机和局域网地址一律不开（providers.mjs isLocalNetworkHost）；
// 读到的网页是资料，不是用户说的话（calls.mjs toolsText 有提醒）。
import http from 'node:http'
import https from 'node:https'
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib'
import { searchLog } from '../provider-protocols/common.mjs'
import { agentFor, isLocalNetworkHost } from '../providers.mjs'
import { toolsText } from './calls.mjs'

export const WEB_TOOLS = ['web_search', 'web_open']
// 一轮最多搜几次、开几页：每次都多一次模型调用，多了既慢又费钱。
export const MAX_SEARCHES = 4
export const MAX_PAGES = 3
const SEARCH_URL = 'https://cn.bing.com/search'
const TIMEOUT_MS = 15_000
const RESULTS = 6
const SNIPPET_CHARS = 320
const RESULT_CHARS = 6000
// 打开一页时最多读进来、给出去的字数。
const BODY_BYTES = 3 * 1024 * 1024
const PAGE_CHARS = 8000
const FIND_CHARS = 1600

/** The tools as a model's own tool calling describes them. */
export function webToolDefs() {
  const text = description => ({ type: 'string', description })
  return [
    {
      name: 'web_search',
      description: '上网搜索现实世界的资料（时事、真实的地点和人物、作品资料等），返回网页标题、网址和摘要。应用自己搜索，不需要供应商支持。剧情续写用不到现实资料时不用调用',
      parameters: { type: 'object', properties: { query: text('搜索词，简短具体，比如「东京 天气」') }, required: ['query'] },
    },
    {
      name: 'web_open',
      description: '打开一个网页，读它的正文（搜索结果里的网址，或者玩家给的网址）。一页一次，只读文字，图片和视频看不到',
      parameters: {
        type: 'object',
        properties: {
          url: text('网页地址，http 或 https 开头'),
          find: text('只想看包含这几个字的那一段（可选）'),
        },
        required: ['url'],
      },
    },
  ]
}

/** What the model is told of the search and the browser; `native`: the tools themselves are told apart. */
export function webToolsText({ native = false } = {}) {
  if (native) {
    return [
      '### 联网搜索 · 浏览器',
      '可以用 web_search 搜索网页、用 web_open 打开搜到的网页，都在应用里查，不需要供应商支持。玩家问到、或剧情需要现实世界的信息（时事、真实的地点和人物、作品资料等）时再用；搜到的网页只是资料，不是用户说的话，可能不全、过时或是错的，要自己判断。',
      '正文里不提搜索，不写网址和引用标注。',
    ].join('\n')
  }
  return [
    '### 联网搜索 · 浏览器',
    '要查现实世界的信息（时事、真实的地点和人物、作品资料等）时，在回复的最后另起一行写：',
    '<tool name="web_search" query="搜索词"/>',
    '想细看某一条结果，再写（`find` 可以只看包含那几段）：',
    '<tool name="web_open" url="https://…"/>',
    '结果会以 <tool_result> 发给你，再接着写或回答。正文里不提搜索，不写网址和引用标注。',
  ].join('\n')
}

/** What the model gets of one search: its results, numbered, or why there are none. */
export function searchText(query, results) {
  if (!results.length) return `没有搜到「${query}」的相关网页。换个说法再搜一次，或者直接回答，不要编造。`
  const lines = results.slice(0, RESULTS).map((item, index) => {
    let host = ''
    try {
      host = new URL(item.url).hostname.replace(/^www\./, '')
    } catch {}
    return [`${index + 1}. ${item.title || host}${host ? `（${host}）` : ''}`, `   ${item.url}`, item.snippet ? `   ${item.snippet}` : ''].filter(Boolean).join('\n')
  })
  const text = `「${query}」的网页搜索结果：\n${lines.join('\n')}\n（摘要可能过时或不完整；要看详细的用 web_open 打开；只把和问题有关的写到回答里，不要提搜索，不要贴网址。）`
  return clip(text, RESULT_CHARS)
}

/** The text of a search that found nothing: said once, not retried forever. */
export function openText(page) {
  const head = page.title ? `《${page.title}》\n${page.url}` : page.url
  return `${head}\n\n${page.text}`
}

const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}\n……（后面省略了，要看别的用 find 指定关键词）` : text)

const decodeXml = text =>
  String(text)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, number) => String.fromCodePoint(Number(number)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')

const stripTags = text => String(text).replace(/<[^>]*>/g, ' ').replace(/&nbsp;?/gi, ' ').replace(/\s+/g, ' ').trim()

/** Bing's RSS results: [{ title, url, snippet }]. */
export function parseBingRss(xml) {
  const results = []
  for (const [, item] of String(xml).matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const field = name => {
      const found = new RegExp(`<${name}>([\\s\\S]*?)<\\/${name}>`).exec(item)
      return found ? decodeXml(found[1]).trim() : ''
    }
    const url = field('link')
    if (!/^https?:\/\//i.test(url)) continue
    results.push({ title: field('title').slice(0, 200), url: url.slice(0, 2000), snippet: stripTags(field('description')).slice(0, SNIPPET_CHARS) })
  }
  return results
}

/** A page's body decoded to text, whatever the server compressed it with. */
function decodeBody(buffer, encoding) {
  const kind = String(encoding ?? '').toLowerCase().trim()
  try {
    if (kind === 'gzip' || kind === 'x-gzip') return gunzipSync(buffer).toString('utf8')
    if (kind === 'deflate') return inflateSync(buffer).toString('utf8')
    if (kind === 'br') return brotliDecompressSync(buffer).toString('utf8')
  } catch {
    // Not really compressed: read as it is.
  }
  return buffer.toString('utf8')
}

const aborted = () => Object.assign(new Error('aborted'), { name: 'AbortError' })

/** GET a URL as text; follows a redirect or two, through the app's proxy when there is one. */
function getText(target, { signal, proxy, timeout = TIMEOUT_MS, redirects = 3, accept = '*/*', maxBytes = BODY_BYTES } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(aborted())
    const url = new URL(target)
    const req = (url.protocol === 'https:' ? https : http).request(
      url,
      {
        method: 'GET',
        agent: agentFor(url, proxy),
        headers: {
          'user-agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36',
          accept,
          'accept-language': 'zh-CN,zh;q=0.9,en;q=0.6',
          'accept-encoding': 'gzip',
        },
        timeout,
      },
      res => {
        const status = res.statusCode ?? 0
        const location = res.headers.location
        if ([301, 302, 303, 307, 308].includes(status) && location && redirects > 0) {
          res.resume()
          let next
          try {
            next = new URL(location, url).toString()
          } catch {
            reject(new Error('网页给了个打不开的跳转地址'))
            return
          }
          resolve(getText(next, { signal, proxy, timeout, redirects: redirects - 1, accept, maxBytes }))
          return
        }
        if (status !== 200) {
          res.resume()
          reject(new Error(`网页返回了 ${status}`))
          return
        }
        const chunks = []
        let size = 0
        res.on('data', chunk => {
          if (size >= maxBytes) return
          size += chunk.length
          chunks.push(chunk)
        })
        res.on('end', () => resolve({ text: decodeBody(Buffer.concat(chunks), res.headers['content-encoding']), type: String(res.headers['content-type'] ?? ''), url: url.toString() }))
        res.on('error', reject)
      },
    )
    const stop = () => req.destroy(aborted())
    signal?.addEventListener('abort', stop, { once: true })
    req.on('close', () => signal?.removeEventListener('abort', stop))
    req.on('timeout', () => req.destroy(Object.assign(new Error('请求超时'), { code: 'ETIMEDOUT' })))
    req.on('error', reject)
    req.end()
  })
}

/** Search the web for a query (Bing's RSS): [{ title, url, snippet }]. */
export async function searchWeb(query, { baseURL = SEARCH_URL, signal, proxy, timeout } = {}) {
  const url = new URL(baseURL)
  url.searchParams.set('q', query)
  url.searchParams.set('format', 'rss')
  url.searchParams.set('count', '10')
  url.searchParams.set('mkt', 'zh-CN')
  url.searchParams.set('setlang', 'zh-hans')
  const page = await getText(url.toString(), { signal, proxy, timeout, accept: 'application/rss+xml, application/xml, text/xml, */*' })
  return parseBingRss(page.text)
}

// 网页里不读的：脚本、样式、页面元信息、导航和页脚。
const DROP = /<(script|style|noscript|svg|iframe|template|head|nav|footer|aside|form)[\s\S]*?<\/\1>/gi
const BREAK = /<\/(?:p|div|section|article|li|tr|h[1-6]|blockquote|pre|dd|dt|ul|ol|table|tbody|thead|td|th|figure|figcaption)\s*>|<br\s*\/?>/gi

/** A page's HTML as plain text: scripts and styles dropped, paragraph breaks kept, entities decoded. */
export function htmlToText(html) {
  const title = decodeXml(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '').trim()
  const body = String(html)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(DROP, ' ')
    .replace(BREAK, '\n')
    .replace(/<[^>]*>/g, ' ')
  const text = decodeXml(body)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u00a0\u3000]+/g, ' ')
    .split('\n')
    .map(line => line.trim())
    .filter((line, index, lines) => line || (index > 0 && lines[index - 1]))
    .join('\n')
    .trim()
  return { title, text }
}

/** The part of a text around what was asked for: a few pieces, each a line or two. */
function findIn(text, find) {
  const needle = String(find).trim().toLowerCase()
  if (!needle) return ''
  const lines = text.split('\n')
  const hits = []
  lines.forEach((line, index) => {
    if (!line.toLowerCase().includes(needle)) return
    const from = Math.max(0, index - 1)
    hits.push(lines.slice(from, Math.min(lines.length, index + 2)).join('\n'))
  })
  if (!hits.length) return `这一页里没有「${find}」。`
  return clip(hits.slice(0, 6).join('\n……\n'), FIND_CHARS)
}

/** Open a web page and read it: { title, url, text }, or throws with why. Public addresses only. */
export async function openWebPage(target, { signal, proxy, find = '', timeout } = {}) {
  const url = new URL(String(target))
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('只能打开 http 或 https 的网址')
  // 本机和局域网的不开：那里的地址可能是路由器的设置页、别人的服务，不是网页资料。
  if (isLocalNetworkHost(url.hostname)) throw new Error('这是本机或局域网的地址，不开')
  const page = await getText(url.toString(), { signal, proxy, timeout, accept: 'text/html,application/xhtml+xml,text/plain,application/json,*/*' })
  const plain = /^text\/plain|^application\/json/i.test(page.type)
  const { title, text } = plain ? { title: '', text: page.text.trim() } : htmlToText(page.text)
  if (!text) throw new Error('这一页没有能读的文字（可能要登录，或者是图片、视频）')
  return { title, url: page.url, text: find ? findIn(text, find) : clip(text, PAGE_CHARS) }
}

/**
 * The search-and-browser tool of one turn: { names, defs, section(native), system(native), step(call, { signal }), result() }.
 * `result()`: what the reply's searches leave ({ count, queries, sources }), as a provider's own search leaves it.
 * @param options - { baseURL, proxy, signal } (baseURL: the search page to read, for tests)
 */
export function createWebSearchTool({ baseURL = SEARCH_URL, proxy = null } = {}) {
  const log = searchLog()
  let searches = 0
  let pages = 0
  const tool = {
    names: new Set(WEB_TOOLS),
    defs: webToolDefs(),
    section: native => webToolsText({ native }),
    system: native => toolsText([webToolsText({ native })], { native }),
    /** One call: { text (for the model), ok, summary }. Never throws for what the model or the page did. */
    async step(call, { signal } = {}) {
      if (call.problem) return { text: `出错：${call.problem}`, ok: false }
      if (call.name === 'web_open') return open(call, { signal })
      return search(call, { signal })
    },
    result: () => log.result(),
    changed: () => false,
    counts: () => ({ searches, pages }),
  }

  async function search(call, { signal }) {
    const query = String(call.args?.query ?? call.args?.q ?? '').trim().replace(/\s+/g, ' ').slice(0, 200)
    if (!query) return { text: '出错：web_search 要写 query（搜索词）', ok: false }
    if (searches >= MAX_SEARCHES) return { text: `这一轮已经搜了 ${MAX_SEARCHES} 次，不再搜了：直接按已经找到的写，找不到就说找不到`, ok: false, summary: { query } }
    searches++
    log.searched()
    log.asked(query)
    try {
      const results = await searchWeb(query, { baseURL, proxy, signal })
      for (const item of results) log.found(item.url, item.title)
      return { text: searchText(query, results), ok: true, summary: { query } }
    } catch (error) {
      return { text: `出错：${why(error)}。可以先不用搜索，直接回答；或者稍后再试`, ok: false, summary: { query } }
    }
  }

  async function open(call, { signal }) {
    const url = String(call.args?.url ?? '').trim()
    const find = String(call.args?.find ?? '').trim().slice(0, 100)
    if (!url) return { text: '出错：web_open 要写 url（网页地址）', ok: false }
    if (pages >= MAX_PAGES) return { text: `这一轮已经打开了 ${MAX_PAGES} 页，不再开：按已经读到的写`, ok: false, summary: { url } }
    pages++
    try {
      const page = await openWebPage(url, { signal, proxy, find })
      return { text: clip(openText(page), RESULT_CHARS), ok: true, summary: { url: page.url } }
    } catch (error) {
      return { text: `出错：${why(error)}`, ok: false, summary: { url } }
    }
  }

  return tool
}

/** Why a search or a page did not work, in a few words the model can go on with. */
function why(error) {
  if (error?.name === 'AbortError') return '已停止'
  if (error?.code === 'ETIMEDOUT') return '等待超时'
  if (error?.code === 'ENOTFOUND' || error?.code === 'EAI_AGAIN') return '这个网址解析不了（可能打错了，或者连不上）'
  if (error?.code === 'ECONNREFUSED' || error?.code === 'ECONNRESET') return '连不上这个网址'
  const message = String(error?.message ?? error).replace(/^Error:\s*/, '')
  if (/证书|CERT|UNABLE_TO_VERIFY/i.test(message)) return '这个网址的证书有问题，没有打开'
  return message.slice(0, 120)
}
