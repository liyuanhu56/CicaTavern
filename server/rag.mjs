// RAG 语义检索 (server/rag.mjs): the worldbook's semantically nearest entries go into the
// prompt instead of the keyword-hit ones, whatever colour their light is — the point is
// sending fewer, more relevant entries (省 token).
//
// The algorithm is the one RPClient (libs/rag) ships, with BAAI bge-small-zh-v1.5
// int8 ONNX instead of its bge-large: on a phone the large one costs about a gigabyte
// resident and its session build froze the whole Node service (the progress window sat
// at 加载模型中 for minutes — same SoC measured the small one: session 0.4s, ~0.04s a
// chunk against the large's 1.4s, and the index of a 707-entry card builds in well under
// a minute). WordPiece over vocab.txt (the same 21128-token BERT vocab the bge-zh family
// shares), CLS pooling, L2-normalised 512-d vectors, cosine
// ranking with a 0.35 floor, chunking by sentence into 480-char blocks with a 64-char overlap,
// the query built from the player's input plus the last few lines of the story. Inference runs
// here in Node through onnxruntime-web's WASM (no native module: the same build works in the
// app's nodejs-mobile and on the desktop). The session is loaded on demand and freed a few
// minutes after the last use.
//
// The index is a cache: data/rag/<cardId>.json, vectors keyed by entry hash, so a card's edits
// only re-embed what changed. Nothing in it is authoritative; delete the file and it rebuilds.
import { createRequire } from 'node:module'
import { readFile, writeFile, mkdir, rename, rm } from 'node:fs/promises'
import { accessSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { msg } from './i18n.mjs'

const require = createRequire(import.meta.url)
const DIR = path.dirname(fileURLToPath(import.meta.url))
// models/rag/ next to the project root (desktop); on the phone it comes from the staged assets
// (files/nodejs-project/models/rag, extracted by NodeRuntime). Checked in order.
const MODEL_DIRS = [path.join(DIR, '..', 'models', 'rag'), path.join(DIR, '..', '..', 'models', 'rag')]
export const RAG_MODEL_ID = 'bge-small-zh-v1.5-int8'
const MODEL_ID = RAG_MODEL_ID
const DIM = 512
const MAX_SEQ = 256
const MAX_CHARS_PER_WORD = 100
// Chunking (RPClient RagChunker): sentence blocks of at most these chars, the next block repeats this many.
const CHUNK_CHARS = 480
const CHUNK_OVERLAP = 64
// Retrieval: no entry below this cosine comes in, whatever the budget.
const MIN_SCORE = 0.35
// Query: the player's input first, then the story's last lines, at most this many chars (RPClient RagQueryBuilder).
const QUERY_CHARS = 512
const RECENT_LINES = 3
// How long the ONNX session stays loaded after the last use before it is freed.
const SESSION_IDLE_MS = 5 * 60 * 1000
// ONNX 会话初始化的上限：正常 1 秒内，卡死的设备走到这里就算失败（看门狗）。
const LOAD_TIMEOUT_MS = 90 * 1000
// A file with another version or model is stale and rebuilds. v3: the model changed to bge-small-zh.
const INDEX_VERSION = 3

const CJK = /[\u4E00-\u9FFF\u3400-\u4DBF\uF900-\uFAFF]/
const PUNCT = /[.,!?;:%()[\]{}<>"'`~@#$%^&*+=|\\/。！？；：，、（）【】《》“”‘’…—·]/
const SENTENCE_END = '。！？.!?；;\n\r…'
const CLOSING = '”’）)】]》>」』"'

// ---------------------------------------------------------------- text pipeline

/** BasicTokenizer: lower-case, CJK chars stand alone, punctuation splits (BertTokenizer.kt port). */
export function basicTokens(text) {
  const out = []
  let buffer = ''
  const flush = () => { if (buffer) { out.push(buffer); buffer = '' } }
  for (const ch of String(text ?? '')) {
    const low = ch.toLowerCase()
    if (/\s/.test(low)) { flush(); out.push(' ') }
    else if (CJK.test(low) || PUNCT.test(low)) { flush(); out.push(' ', low, ' ') }
    else buffer += low
  }
  flush()
  return out.join(' ').split(/\s+/).filter(Boolean)
}

/** WordPiece: greedy longest match, '##' continuations, one [UNK] for an unmatchable word. */
export function makeTokenizer(vocab) {
  const ids = new Map()
  for (const [index, word] of vocab.entries()) if (word && !ids.has(word)) ids.set(word, index)
  const unknown = ids.get('[UNK]')
  const cls = ids.get('[CLS]')
  const sep = ids.get('[SEP]')
  if (unknown === undefined || cls === undefined || sep === undefined) throw new Error('models/rag/vocab.txt 缺少 [UNK]/[CLS]/[SEP]')
  const piece = word => {
    if (word.length > MAX_CHARS_PER_WORD) return [unknown]
    const out = []
    let start = 0
    while (start < word.length) {
      let end = word.length
      let found
      while (start < end) {
        const candidate = start === 0 ? word.slice(start, end) : `##${word.slice(start, end)}`
        found = ids.get(candidate)
        if (found !== undefined) break
        end -= 1
      }
      if (found === undefined) return [unknown]
      out.push(found)
      start = end
    }
    return out
  }
  return {
    unknown, cls, sep, size: ids.size,
    /** token ids with [CLS] … [SEP], cut to MAX_SEQ. */
    encode(text) {
      const content = []
      for (const word of basicTokens(text)) content.push(...piece(word))
      if (content.length > MAX_SEQ - 2) content.length = MAX_SEQ - 2
      return [cls, ...content, sep]
    },
  }
}

/** Sentences: split after end marks, keeping trailing quotes with the sentence (RagSentenceSplitter port). */
export function sentences(text) {
  const text_ = String(text ?? '')
  const out = []
  let current = ''
  let index = 0
  const push = () => { const s = current.trim(); if (s) out.push(s); current = '' }
  while (index < text_.length) {
    const ch = text_[index]
    current += ch
    index += 1
    if (!SENTENCE_END.includes(ch)) continue
    while (index < text_.length && SENTENCE_END.includes(text_[index])) { current += text_[index]; index += 1 }
    while (index < text_.length && CLOSING.includes(text_[index])) { current += text_[index]; index += 1 }
    push()
  }
  push()
  return out
}

/** The entry text as sentence blocks of ≤maxChars, each later block opening with the previous one's tail (≤overlap). */
export function chunks(text, maxChars = CHUNK_CHARS, overlap = CHUNK_OVERLAP) {
  const parts = sentences(text)
  if (!parts.length) return []
  const block = Math.max(1, maxChars - Math.max(0, overlap))
  const blocks = []
  let current = ''
  const flush = () => { const s = current.trim(); if (s) blocks.push(s); current = '' }
  for (const sentence of parts) {
    for (let start = 0; start < sentence.length; start += block) {
      const piece = sentence.slice(start, start + block)
      if (current && current.length + piece.length > block) flush()
      current += piece
    }
  }
  flush()
  if (blocks.length <= 1 || overlap <= 0) return blocks
  const out = [blocks[0]]
  for (let i = 1; i < blocks.length; i++) out.push(out[i - 1].slice(-Math.min(overlap, out[i - 1].length)) + blocks[i])
  return out
}

/** The query text: the player's input first, then the story's last lines, tails kept, ≤QUERY_CHARS. */
export function queryText(input, recent) {
  const pieces = []
  let budget = QUERY_CHARS
  const take = (text, fromTail) => {
    const clean = String(text ?? '').trim()
    if (!clean || budget <= 0) return
    const piece = clean.length > budget ? (fromTail ? clean.slice(clean.length - budget) : clean.slice(0, budget)) : clean
    budget -= piece.length + 1 // the joining newline
    pieces.push(piece)
  }
  take(input, false)
  for (const line of (recent ?? []).slice(-RECENT_LINES).reverse()) take(line, true)
  return pieces.join('\n')
}

/** Cosine of two L2-normalised vectors is their dot product. */
export function cosine(a, b) {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i]
  return sum
}

const hashOf = text => createHash('sha1').update(String(text ?? ''), 'utf8').digest('hex').slice(0, 12)
const vecB64 = vec => Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength).toString('base64')
const vecOf = b64 => { const buf = Buffer.from(b64, 'base64'); return new Float32Array(buf.buffer, buf.byteOffset, DIM) }
const exists = p => { try { accessSync(p); return true } catch { return false } }

// ---------------------------------------------------------------- the service

export function createRag(store, { tellPages = () => {}, onFailed = null } = {}) {
  const dir = path.join(store.dirs.root, 'rag')
  const fileOf = cardId => path.join(dir, `${cardId}.json`)
  // One index in memory (the last card asked about): a chat asks every turn, the file is a few megabytes.
  let cache = null
  // Cards with a build running: cardId → { at, total }.
  const running = new Map()
  // 卡建索引最近一次失败：cardId → { message, at }。失败后短时间内不再自动重建
  // （手机上 ONNX 初始化若挂死，反复自动重试只会耗电；玩家手动点重建不受限制）。
  const failed = new Map()
  const RETRY_AFTER_MS = 5 * 60_000
  // The inference session, loaded on demand, freed after a few minutes of quiet.
  let ort = null
  let session = null
  let tokenizer = null
  let sessionTimer = null

  const modelDir = MODEL_DIRS.find(dir => exists(path.join(dir, `${MODEL_ID}.onnx`)) && exists(path.join(dir, 'vocab.txt')))
  const modelMissing = () => !modelDir

  function dropSession() {
    try { session?.release?.() } catch { /* already gone */ }
    session = null
    tokenizer = null
  }

  async function loadSession() {
    if (session) { clearTimeout(sessionTimer); sessionTimer = setTimeout(dropSession, SESSION_IDLE_MS); return }
    if (modelMissing()) throw httpError404()
    // ONNX 初始化在个别设备（nodejs-mobile）上可能挂死不报错：玩家看到的就是进度窗停在
    // 「加载模型中…」点哪都没反应。给它一个上限，超时按失败处理，真实原因进错误日志，
    // 别让进度窗无限转圈。
    ort = ort ?? require('onnxruntime-web')
    const created = (async () => {
      ort.env.wasm.numThreads = 1
      ort.env.wasm.proxy = false
      // require.resolve lands on a file inside dist/: the wasm loader lives beside it.
      // ORT joins this prefix by plain string concatenation, so it must end with the separator.
      ort.env.wasm.wasmPaths = path.dirname(require.resolve('onnxruntime-web')) + path.sep
      const data = await readFile(path.join(modelDir, `${MODEL_ID}.onnx`))
      return ort.InferenceSession.create(data, { executionProviders: ['wasm'] })
    })()
    const watchdog = new Promise((_, reject) => setTimeout(() => reject(new Error(msg`ONNX 会话初始化超过 ${Math.round(LOAD_TIMEOUT_MS / 1000)} 秒未完成（设备上推理初始化挂住了）`)), LOAD_TIMEOUT_MS))
    session = await Promise.race([created, watchdog])
    const vocab = (await readFile(path.join(modelDir, 'vocab.txt'), 'utf8')).split('\n').map(line => line.replace(/\r$/, '')).filter(Boolean)
    tokenizer = makeTokenizer(vocab)
    clearTimeout(sessionTimer)
    sessionTimer = setTimeout(dropSession, SESSION_IDLE_MS)
  }

  const httpError404 = () => Object.assign(new Error(msg`本地没有 RAG 模型（models/rag/）：先跑 node scripts/stage-models.mjs`), { status: 400 })

  /** One text → one normalised vector. */
  async function embed(text) {
    await loadSession()
    const ids = tokenizer.encode(text)
    const len = ids.length
    const results = await session.run({
      input_ids: new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, len]),
      attention_mask: new ort.Tensor('int64', BigInt64Array.from({ length: len }, () => 1n), [1, len]),
      token_type_ids: new ort.Tensor('int64', BigInt64Array.from({ length: len }, () => 0n), [1, len]),
    })
    const output = results[session.outputNames[0]]
    const dim = output.dims[2]
    const vec = new Float32Array(output.data.slice(0, dim))
    let norm = 0
    for (const v of vec) norm += v * v
    norm = Math.sqrt(norm) || 1
    for (let i = 0; i < dim; i++) vec[i] /= norm
    return vec
  }

  /** The entries worth embedding: enabled, with content, not the 常驻 ones (those are in the prefix anyway). */
  /** 索引范围 (设置 → 扫描 → 索引范围)：'card' 只卡自带的，'mounted' 卡自带+挂载的（默认），'all' 连全局世界书也进。
   * 卡自带的书 id 固定 card-<cardId>（chats.mjs booksForCard）；全局书按 settings.globalBookIds 认。 */
  async function booksInScope(cardId, books) {
    let scope = 'mounted'
    let globalIds = []
    try {
      const settings = await store.getSettings()
      scope = settings.ragScope ?? 'mounted'
      globalIds = settings.globalBookIds ?? []
    } catch { /* 旧数据: mounted */ }
    if (scope === 'all') return books
    const own = `card-${cardId}`
    return books.filter(book => {
      if (book.id === own) return true
      if (scope === 'card') return false
      return !globalIds.includes(book.id) // mounted: 挂载的进，全局的不进
    })
  }

  function indexable(books) {
    const out = []
    for (const book of books ?? []) {
      for (const entry of book.entries ?? []) {
        if (entry.enabled === false || entry.constant === true || entry.initvar === true) continue
        const text = String(entry.content ?? '').trim()
        if (!text) continue
        out.push({ ref: `${book.id}:${entry.uid}`, book: book.name ?? book.id, comment: entry.comment ?? '', text, hash: hashOf(`${entry.comment ?? ''}\u0000${text}`) })
      }
    }
    return out
  }

  /** Build or refresh the card's index in the background. Resolves when the build ends (or never starts). */
  async function ensure(cardId, books, { manual = false } = {}) {
    if (running.has(cardId) || modelMissing()) return
    // 刚失败过又没到重试时间就不自动再来：手机上初始化挂死时，对话每轮都触发 ensure，
    // 失败→重建→失败只会白耗电；玩家手动点「重建语义索引」随时放行。
    const lastFail = failed.get(cardId)
    if (!manual && lastFail && Date.now() - lastFail.at < RETRY_AFTER_MS) return
    const wanted = indexable(await booksInScope(cardId, books))
    let saved = null
    try { saved = JSON.parse(await readFile(fileOf(cardId), 'utf8')) } catch { saved = null }
    if (saved?.v === INDEX_VERSION && saved.model === MODEL_ID) {
      const known = new Map((saved.parts ?? []).map(part => [part.ref, part.hash]))
      if (known.size === wanted.length && wanted.every(w => known.get(w.ref) === w.hash)) return
    }
    const old = new Map((saved?.parts ?? []).map(part => [part.ref, part]))
    const parts = []
    const state = { at: 0, total: wanted.length, phase: 'loading' }
    running.set(cardId, state)
    tellPages({ kind: 'rag', id: cardId, building: true, ...state })
    try {
      // 模型加载（读 ~24MB + 建会话）单独报：进度窗先显示「加载模型中…」，建好会话就进逐条计数。
      await loadSession()
      state.phase = 'embedding'
      for (const w of wanted) {
        const part = old.get(w.ref)
        if (part && part.hash === w.hash && Array.isArray(part.chunks)) { parts.push(part) }
        else {
          const vectors = []
          // 逐段 embed（批量在 wasm 上实测更慢：padding 让短段陪跑，A/B 14.6s vs 31s）。手机上一段一两秒，
          // 707 条的卡首建约一小时，此后 hash 相同的条目不再重算。
          for (const piece of chunks(w.text)) vectors.push({ h: hashOf(piece), v: vecB64(await embed(piece)) })
          parts.push({ ref: w.ref, book: w.book, hash: w.hash, chunks: vectors })
        }
        // 每条都报：进度窗两秒一查，一直动才看得出活着。
        state.at += 1
        tellPages({ kind: 'rag', id: cardId, building: true, at: state.at, total: state.total, phase: state.phase })
      }
      await mkdir(dir, { recursive: true })
      const file = { v: INDEX_VERSION, model: MODEL_ID, dim: DIM, builtAt: Date.now(), parts }
      const tmp = `${fileOf(cardId)}.tmp`
      await writeFile(tmp, JSON.stringify(file))
      await rename(tmp, fileOf(cardId))
      if (cache?.cardId === cardId) cache = { cardId, file }
      failed.delete(cardId)
    } catch (error) {
      // 失败要看得见：真实原因进错误日志（stack 截短），status 带给进度窗，并记入退避表。
      failed.set(cardId, { message: String(error?.message ?? error), at: Date.now() })
      onFailed?.({ what: msg`语义索引（${cardId}）`, message: String(error?.message ?? error), stack: error?.stack })
      throw error
    } finally {
      running.delete(cardId)
      const done = await stats(cardId)
      tellPages({ kind: 'rag', id: cardId, building: false, at: done.entries, total: done.entries, ready: done.ready, error: failed.get(cardId)?.message ?? null })
    }
  }

  /**
   * The card's semantically nearest entries, or null while there is no usable index (the caller
   * keeps its keyword hits and asks ensure() to build in the background).
   */
  async function recall(cardId, books, input, recent, { topK = 6 } = {}) {
    if (running.has(cardId)) return null
    books = await booksInScope(cardId, books)
    let file = cache?.cardId === cardId ? cache.file : null
    if (!file) {
      try { file = JSON.parse(await readFile(fileOf(cardId), 'utf8')) } catch { return null }
      if (!file || file.v !== INDEX_VERSION || file.model !== MODEL_ID) return null
      cache = { cardId, file }
    }
    const parts = file.parts ?? []
    if (!parts.length) return []
    const vector = await embed(queryText(input, recent))
    // Per entry keep its best chunk, drop the noise, sort stably, cut to the budget.
    const best = new Map()
    for (const part of parts) {
      for (const chunk of part.chunks ?? []) {
        const score = cosine(vector, vecOf(chunk.v))
        if (!(score >= MIN_SCORE)) continue
        const previous = best.get(part.ref)
        if (previous === undefined || score > previous.score) best.set(part.ref, { ref: part.ref, score })
      }
    }
    const byBook = new Map((books ?? []).flatMap(book => (book.entries ?? []).map(entry => [`${book.id}:${entry.uid}`, entry])))
    return [...best.values()]
      .sort((a, b) => b.score - a.score || (a.ref < b.ref ? -1 : 1))
      .slice(0, Math.max(1, Math.trunc(Number(topK)) || 6))
      .map(hit => ({ ref: hit.ref, entry: byBook.get(hit.ref), score: hit.score }))
      .filter(hit => hit.entry)
  }

  function status(cardId) {
    const run = running.get(cardId)
    const fail = failed.get(cardId)
    return { building: Boolean(run), at: run?.at ?? 0, total: run?.total ?? 0, phase: run?.phase ?? null, modelReady: !modelMissing(), error: run ? null : fail?.message ?? null, failedAt: run ? null : fail?.at ?? null }
  }

  async function stats(cardId) {
    try {
      const file = JSON.parse(await readFile(fileOf(cardId), 'utf8'))
      return { ready: file.v === INDEX_VERSION && file.model === MODEL_ID, entries: file.parts?.length ?? 0, builtAt: file.builtAt ?? 0 }
    } catch { return { ready: false, entries: 0, builtAt: 0 } }
  }

  /** 索引里有什么 (卡片菜单 → 查看语义索引): one row per indexed entry, its text included so the player
   * can see what a recall would send. The index file stores only hashes and vectors, so the text comes
   * from the books the caller passes in, chunked the same way the build did and matched by hash; a part
   * whose text is gone from the books (entry deleted or edited since) shows without its text. */
  async function indexList(cardId, books) {
    books = await booksInScope(cardId, books)
    let file = null
    try { file = JSON.parse(await readFile(fileOf(cardId), 'utf8')) } catch { return { ready: false, entries: [], builtAt: 0 } }
    const ready = file.v === INDEX_VERSION && file.model === MODEL_ID
    // textOf: chunk hash → the text, from the same chunking the build used.
    const textOf = new Map()
    for (const w of indexable(books)) for (const piece of chunks(w.text)) textOf.set(hashOf(piece), piece)
    const rows = (file.parts ?? []).map(part => {
      const texts = (part.chunks ?? []).map(chunk => textOf.get(chunk.h) ?? null).filter(text => text !== null)
      return { ref: part.ref, book: part.book ?? '', hash: part.hash, chunks: (part.chunks ?? []).length, texts }
    })
    return { ready, entries: rows, builtAt: file.builtAt ?? 0 }
  }

  async function forget(cardId) {
    running.delete(cardId)
    failed.delete(cardId)
    if (cache?.cardId === cardId) cache = null
    await rm(fileOf(cardId), { force: true })
  }

  return { ensure, recall, status, stats, indexList, forget, MODEL_DIRS, MODEL_ID }
}
