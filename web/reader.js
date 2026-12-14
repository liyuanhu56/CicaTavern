// 终端 (web/reader.js): our own terminal for a card — 总览 / 角色 / 委托 / 通讯 / 朋友圈, drawn here.
//
// The card's own terminal (墮天特区 and others) is the card's scripts drawing windows, and it needs a host that
// runs them as SillyTavern does (one global scope, same origin, `z` and friends preloaded). Rather than keep
// chasing that, this draws the same thing from the data the terminal would have shown: the card's worldbook,
// grouped by the sections its comments name (「委托与事件/委托正文/…」), and the chat's variables (MVU state and
// the chat-scope ones). Nothing of the card's code runs here, so it works whatever the card's scripts do.
//
// Everything it shows comes from the server: GET /api/cards/:id/book for the book, GET /api/chats/:id for the
// variables.
import { t } from '/i18n.js'

// The pages, in the order the cards' own terminals put them. A page with nothing in it is not shown; a section
// no page claims goes to 其他, so nothing the card ships is lost.
const PAGES = [
  { key: 'overview', label: t`总览`, test: /总览|概览|主页|首页|近况|状态|自己|overview|status|home/i },
  { key: 'cast', label: t`角色`, test: /角色|人物|关系|名册|好友|同伴|队伍|contacts?|cast|relations?|friends/i },
  { key: 'quests', label: t`委托`, test: /委托|任务|事件|待办|目标|quests?|tasks?/i },
  { key: 'messages', label: t`通讯`, test: /通讯|消息|短信|邮件|电话|留言|messages?|mail|sms/i },
  { key: 'moments', label: t`朋友圈`, test: /朋友圈|动态|广场|社交|moments|feed/i },
]

/**
 * @param deps - { el, api }
 * @returns { open(card) }
 */
export function initReader({ el, api }) {
  let dialog = null

  const node = (tag, attrs = {}, children = []) => {
    const n = document.createElement(tag)
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue
      if (k === 'class') n.className = v
      else if (k === 'text') n.textContent = v
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v)
      else n.setAttribute(k, v === true ? '' : v)
    }
    for (const c of [].concat(children)) if (c) n.append(c)
    return n
  }

  // 「委托与事件/委托正文/…」: the part before the first slash is the section, the rest names the entry in it.
  const sectionOf = comment => {
    const text = String(comment ?? '').trim()
    const cut = text.indexOf('/')
    return cut < 0 ? (text || t`其他`) : text.slice(0, cut)
  }
  const subOf = comment => String(comment ?? '').split('/').slice(1).join(' / ').trim()

  const flatten = (value, path = '', depth = 0, out = []) => {
    if (depth > 12) return out
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [k, v] of Object.entries(value)) {
        const p = path ? `${path}.${k}` : k
        if (v && typeof v === 'object') flatten(v, p, depth + 1, out)
        else out.push({ path: p, value: typeof v === 'string' ? v : JSON.stringify(v) })
      }
    } else if (Array.isArray(value)) {
      value.forEach((v, i) => {
        const p = `${path}[${i}]`
        if (v && typeof v === 'object') flatten(v, p, depth + 1, out)
        else out.push({ path: p, value: typeof v === 'string' ? v : JSON.stringify(v) })
      })
    } else out.push({ path: path || '(root)', value: String(value) })
    return out
  }

  const bookRows = entries => entries.map(e => {
    const comment = String(e.comment ?? '').trim()
    return {
      uid: e.uid,
      title: comment || `#${e.uid}`,
      section: sectionOf(comment),
      sub: subOf(comment),
      text: String(e.content ?? ''),
      constant: e.constant === true,
      enabled: e.enabled !== false,
    }
  })

  // Which page a section belongs to: the first whose words it uses, else 其他.
  const pageOf = section => (PAGES.find(p => p.test.test(section)) ?? { key: 'other' }).key

  async function open(card, current) {
    dialog = dialog ?? document.body.appendChild(node('dialog', { class: 'dialog wide term', 'aria-label': t`终端` }))
    const body = node('div', { class: 'term-body' }, node('p', { class: 'hint', text: t`正在读取…` }))
    dialog.replaceChildren(body)
    if (!dialog.open) dialog.showModal()

    let book = { entries: [] }
    let chat = null
    try {
      book = await api(`/api/cards/${card.id}/book`).catch(() => ({ entries: [] }))
    } catch {
      book = { entries: [] }
    }
    // The chat the page has open, not the first one the card has: the variables read here are the ones the
    // conversation is at, so the terminal and the story are the same. A chat of another card is not this one's.
    // frameInfo brings the card's asset index (立绘, 界面图), the one its own frames use.
    try {
      const open = current && (!current.cardId || current.cardId === card.id) ? current.id : null
      if (open) chat = await api(`/api/chats/${open}?frameInfo=1`)
      else {
        const chats = await api(`/api/chats?cardId=${encodeURIComponent(card.id)}`)
        const first = (chats ?? [])[0]
        if (first) chat = await api(`/api/chats/${first.id}?frameInfo=1`)
      }
    } catch {
      chat = null
    }

    const rows = bookRows(book.entries ?? [])
    // Book entries by page, sections kept in the order the card wrote them.
    const byPage = new Map()
    for (const r of rows) {
      const key = pageOf(r.section)
      if (!byPage.has(key)) byPage.set(key, new Map())
      const sections = byPage.get(key)
      if (!sections.has(r.section)) sections.set(r.section, [])
      sections.get(r.section).push(r)
    }

    // The state's own fields (not nested) are what 总览 shows at the top: 时间, 地点, 进度, 好感…
    const stateRows = chat?.state ? flatten(chat.state) : []
    const chatVarRows = chat?.frameVars ? flatten(chat.frameVars) : []
    const quick = stateRows.filter(r => !r.path.includes('.') && !r.path.includes('[') && r.value.length <= 120)

    // 图片: the chat's asset index, the one the card's own frames use. Who has a 立绘, and the card's 界面图.
    const assets = chat?.frameInfo?.assets ?? chat?.assets ?? null
    const characters = Array.isArray(assets?.characters) ? assets.characters : []
    const listed = list => (Array.isArray(list) ? list.filter(item => item && item.name && item.file) : [])
    const imageList = listed(assets?.images)
    // Pictures written inside book entries (`![x](data:…)` / `![x](https://…)` / `<img src="…">`): cards like
    // 墮天特区 keep their real pictures there, not in the asset index. The same picture in many entries shows once.
    const entryPictures = []
    {
      const seen = new Set()
      const re = /!\[[^\]]*\]\(\s*([^)\s]+)\s*\)|<img\b[^>]*\bsrc=["']([^"']+)["']/gi
      for (const r of rows) for (const m of String(r.text ?? '').matchAll(re)) {
        const raw = (m[1] ?? m[2] ?? '').trim()
        if (!/^(data:image\/|https?:\/\/)/i.test(raw) || seen.has(raw)) continue
        seen.add(raw)
        entryPictures.push({ name: r.sub || r.title, src: raw })
      }
    }
    const pictureUrl = (kind, file) => (file ? `/api/${kind}/${encodeURIComponent(card.id)}/${encodeURIComponent(file)}` : '')
    const keyOf = name => String(name ?? '').trim().toLowerCase()
    const characterOf = name => {
      const want = keyOf(name)
      if (!want) return null
      return characters.find(c => [c.id, c.name, ...(c.aliases ?? [])].some(n => keyOf(n) === want)) ?? null
    }
    // The picture an entry has: a character of that name (their 立绘), else a 界面图 of that name.
    const pictureOf = r => {
      const names = [r.sub, r.title, String(r.sub ?? '').split('/').pop(), String(r.title ?? '').split('/').pop()].filter(Boolean)
      for (const name of names) {
        const who = characterOf(name)
        if (who?.sprite) return { src: pictureUrl('sprites', who.sprite), alt: who.name }
      }
      for (const name of names) {
        const found = imageList.find(item => keyOf(item.name) === keyOf(name))
        if (found) return { src: pictureUrl('images', found.file), alt: found.name }
      }
      return null
    }
    // A picture a name stands for: one of the card's own (立绘, then 界面图), else the name as it was written.
    const srcOfName = raw => {
      const who = characterOf(raw)
      if (who?.sprite) return pictureUrl('sprites', who.sprite)
      const found = imageList.find(item => keyOf(item.name) === keyOf(raw))
      return found ? pictureUrl('images', found.file) : raw
    }
    // A line that is a picture on its own (markdown, or an <img>) is drawn as one; the rest stays text.
    const IMAGE_LINE = /^(?:!\[[^\]]*\]\(\s*([^)\s]+)\s*\)|<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>)$/i
    const textBlocks = text => {
      const out = []
      let buffer = []
      const flush = () => {
        if (buffer.length) out.push(node('pre', { class: 'term-text', text: buffer.join('\n') }))
        buffer = []
      }
      for (const line of String(text).split('\n')) {
        const found = IMAGE_LINE.exec(line.trim())
        if (!found) { buffer.push(line); continue }
        flush()
        out.push(node('img', { class: 'term-pic', src: srcOfName(found[1] ?? found[2]), alt: '', loading: 'lazy' }))
      }
      flush()
      return out
    }

    const pages = []
    if (quick.length || byPage.has('overview')) pages.push({ key: 'overview', label: t`总览` })
    for (const p of PAGES) {
      if (p.key === 'overview') continue
      if (byPage.has(p.key)) pages.push({ key: p.key, label: p.label })
    }
    if (byPage.has('other')) pages.push({ key: 'other', label: t`其他` })
    // The page is there whenever there is something to show — or whenever the card carries scripts, whose art the
    // reader does not run (墮天特区 keeps its 立绘 inside its own terminal script, which fetches them online). The
    // empty page then says where the card's pictures actually live instead of looking broken.
    if (characters.some(c => c.sprite) || imageList.length || entryPictures.length || card.helperScripts) pages.push({ key: 'pictures', label: t`图片` })
    if (stateRows.length || chatVarRows.length) pages.push({ key: 'vars', label: t`变量` })

    const list = node('div', { class: 'term-list' })
    const detail = node('div', { class: 'term-detail' }, node('p', { class: 'hint', text: t`点左边的一项看内容。` }))
    const search = node('input', { class: 'term-search', type: 'search', placeholder: t`搜索…`, 'aria-label': t`搜索` })
    const nav = node('nav', { class: 'term-nav' })

    let mode = pages[0]?.key ?? 'vars'
    let query = ''

    const showEntry = r => {
      const picture = pictureOf(r)
      detail.replaceChildren(...[
        node('h3', { text: r.sub || r.title }),
        node('p', { class: 'hint', text: `${r.section}${r.constant ? t` · 常驻` : ''}${r.enabled ? '' : t` · 已停用`}` }),
        picture ? node('img', { class: 'term-pic', src: picture.src, alt: picture.alt, loading: 'lazy' }) : null,
        ...textBlocks(r.text),
      ].filter(Boolean))
    }

    const showPictures = (items, label) => items.length ? node('div', { class: 'term-group' }, [
      node('div', { class: 'term-group-label', text: label }),
      node('div', { class: 'term-gallery' }, items.map(item => node('button', {
      class: 'term-thumb', type: 'button',
      onclick: () => detail.replaceChildren(
        node('h3', { text: item.name }),
        node('img', { class: 'term-pic', src: item.src, alt: item.name }),
      ),
    }, [
      node('img', { src: item.src, alt: '', loading: 'lazy' }),
      node('span', { class: 'term-thumb-name', text: item.name }),
    ])))
    ]) : null

    const paintPictures = q => {
      const hits = items => (q ? items.filter(item => keyOf(item.name).includes(q)) : items)
      const people = hits(characters.filter(c => c.sprite).map(c => ({ name: c.name, src: pictureUrl('sprites', c.sprite) })))
      const pictures = hits(imageList.map(item => ({ name: item.name, src: pictureUrl('images', item.file) })))
      const fromBook = hits(entryPictures)
      list.append(...[showPictures(people, t`立绘`), showPictures(pictures, t`界面图`), showPictures(fromBook, t`世界书里的图`)].filter(Boolean))
      if (!list.childElementCount) list.append(
        node('p', { class: 'hint', text: q ? t`没有匹配的图片。` : t`这张卡没有能直接显示的图。` }),
        ...(q ? [] : [node('p', { class: 'hint', text: t`卡的图多半存在它自带的脚本里（终端不运行卡的代码；有些卡的界面自己从网上取图），或要靠导入图片包。给卡配上立绘或界面图后这里就能看：卡片菜单 → 角色名册、配图设置。` })]),
      )
    }

    const sectionBlock = (section, hits) => node('details', { class: 'term-section', open: hits.length <= 8 }, [
      node('summary', { text: t`${section}（${hits.length}）` }),
      ...hits.map(r => node('button', {
        class: 'term-item', type: 'button',
        onclick: () => showEntry(r),
        text: r.sub || r.title,
      })),
    ])

    const paintOverview = q => {
      if (card.hasAvatar) list.append(node('div', { class: 'term-cover' }, node('img', { src: `/api/cards/${card.id}/avatar`, alt: card.name, loading: 'lazy' })))
      const fields = q ? quick.filter(r => r.path.toLowerCase().includes(q) || r.value.toLowerCase().includes(q)) : quick
      if (fields.length) {
        list.append(node('div', { class: 'term-stats' }, fields.map(r =>
          node('div', { class: 'term-stat' }, [
            node('span', { class: 'term-stat-label', text: r.path }),
            node('span', { class: 'term-stat-value', text: r.value }),
          ]),
        )))
      }
      for (const [section, items] of byPage.get('overview') ?? []) {
        const hits = q ? items.filter(r => r.title.toLowerCase().includes(q) || r.text.toLowerCase().includes(q)) : items
        if (hits.length) list.append(sectionBlock(section, hits))
      }
      if (!list.childElementCount) list.append(node('p', { class: 'hint', text: q ? t`没有匹配的条目。` : t`这个对话还没有数据：先聊几轮，总览就有东西了。` }))
    }

    const paintVars = q => {
      for (const [title, rows2] of [[t`MVU 状态`, stateRows], [t`对话变量`, chatVarRows]]) {
        const hits = q ? rows2.filter(r => r.path.toLowerCase().includes(q) || r.value.toLowerCase().includes(q)) : rows2
        if (!hits.length) continue
        list.append(node('details', { class: 'term-section', open: title === t`MVU 状态` }, [
          node('summary', { text: t`${title}（${hits.length}）` }),
          ...hits.map(r => node('button', {
            class: 'term-item', type: 'button',
            onclick: () => detail.replaceChildren(
              node('h3', { text: r.path }),
              node('pre', { class: 'term-text', text: String(r.value) }),
            ),
            text: r.path,
          })),
        ]))
      }
      if (!list.childElementCount) list.append(node('p', { class: 'hint', text: q ? t`没有匹配的变量。` : t`这个对话还没有变量。` }))
    }

    const paint = () => {
      const q = query.trim().toLowerCase()
      list.replaceChildren()
      if (mode === 'overview') paintOverview(q)
      else if (mode === 'vars') paintVars(q)
      else if (mode === 'pictures') paintPictures(q)
      else {
        for (const [section, items] of byPage.get(mode) ?? []) {
          const hits = q ? items.filter(r => r.title.toLowerCase().includes(q) || r.text.toLowerCase().includes(q)) : items
          if (hits.length) list.append(sectionBlock(section, hits))
        }
        if (!list.childElementCount) list.append(node('p', { class: 'hint', text: q ? t`没有匹配的条目。` : t`这一页没有东西。` }))
      }
      for (const b of nav.children) b.classList.toggle('on', b.dataset.page === mode)
    }

    for (const p of pages) {
      nav.append(node('button', {
        class: 'term-nav-btn', type: 'button', 'data-page': p.key,
        onclick: () => { mode = p.key; detail.replaceChildren(node('p', { class: 'hint', text: t`点上面的一项看内容。` })); paint() },
        text: p.label,
      }))
    }

    search.addEventListener('input', () => { query = search.value; paint() })

    dialog.replaceChildren(node('form', { method: 'dialog', class: 'term-form' }, [
      node('header', { class: 'term-head' }, [
        node('button', { class: 'term-back', type: 'button', value: 'close', text: '‹', 'aria-label': t`返回` }),
        node('h2', { text: card.name }),
        search,
      ]),
      node('div', { class: 'term-main' }, [list, detail]),
      nav,
    ]))
    paint()
  }

  return { open }
}
