// 终端资料阅读器 (终端阅读器): the card's own worldbook and the chat's variables, read and searchable, in one page.
//
// The card's terminal (堕天特区) draws its windows of its own and reads a name another of the card's scripts leaves
// at the top; a host that runs each script apart cannot give it that. This reader does not need the terminal: it reads
// what the terminal would have shown — the card's worldbook by its sections, and the chat's variables (MVU state and
// the chat-scope ones) as they are now.
//
// Everything it shows comes from the server: GET /api/cards/:id/book for the book, GET /api/chats/:id for the
// variables. Nothing of the card's own code runs here, so it works whatever the card's scripts do.
import { t } from '/i18n.js'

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
      else if (k === 'html') n.innerHTML = v
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v)
      else n.setAttribute(k, v === true ? '' : v)
    }
    for (const c of [].concat(children)) if (c) n.append(c)
    return n
  }

  // The sections the worldbook's own comments name: 「委托与事件/委托正文/…」 — the first part is the section.
  const sectionOf = comment => {
    const text = String(comment ?? '').trim()
    const cut = text.indexOf('/')
    return cut < 0 ? (text || t`其他`) : text.slice(0, cut)
  }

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

  /** One book entry, its section, and its text. */
  const bookRows = entries => entries.map(e => ({
    uid: e.uid,
    title: String(e.comment ?? '').trim() || `#${e.uid}`,
    section: sectionOf(e.comment),
    sub: String(e.comment ?? '').split('/').slice(1).join(' / '),
    text: String(e.content ?? ''),
    constant: e.constant === true,
    enabled: e.enabled !== false,
  }))

  async function open(card) {
    dialog = dialog ?? document.body.appendChild(node('dialog', { class: 'dialog wide reader', 'aria-label': t`终端资料阅读器` }))
    const body = node('div', { class: 'reader-body' }, node('p', { class: 'hint', text: t`正在读取…` }))
    dialog.replaceChildren(body)
    if (!dialog.open) dialog.showModal()

    let book = { entries: [] }
    let chat = null
    try {
      book = await api(`/api/cards/${card.id}/book`).catch(() => ({ entries: [] }))
    } catch {
      book = { entries: [] }
    }
    try {
      const chats = await api(`/api/chats?cardId=${encodeURIComponent(card.id)}`)
      const open = (chats ?? [])[0]
      if (open) chat = await api(`/api/chats/${open.id}`)
    } catch {
      chat = null
    }

    const rows = bookRows(book.entries ?? [])
    const sections = new Map()
    for (const r of rows) {
      if (!sections.has(r.section)) sections.set(r.section, [])
      sections.get(r.section).push(r)
    }

    const stateRows = chat?.state ? flatten(chat.state) : []
    const chatVarRows = chat?.frameVars ? flatten(chat.frameVars) : []

    const list = node('div', { class: 'reader-list' })
    const detail = node('div', { class: 'reader-detail' })
    const search = node('input', { class: 'reader-search', type: 'search', placeholder: t`搜索条目名或正文…`, 'aria-label': t`搜索` })

    let mode = 'book'
    let query = ''

    const paint = () => {
      const q = query.trim().toLowerCase()
      list.replaceChildren()
      detail.replaceChildren()

      if (mode === 'book') {
        for (const [section, items] of [...sections.entries()].sort((a, b) => b[1].length - a[1].length)) {
          const hits = q ? items.filter(r => r.title.toLowerCase().includes(q) || r.text.toLowerCase().includes(q)) : items
          if (!hits.length) continue
          const open = node('details', { class: 'reader-section' }, [
            node('summary', { text: `${section}（${hits.length}）` }),
            ...hits.map(r => node('button', {
              class: 'reader-item', type: 'button',
              onclick: () => showEntry(r),
              text: r.sub || r.title,
            })),
          ])
          list.append(open)
        }
        if (!list.childElementCount) list.append(node('p', { class: 'hint', text: q ? t`没有匹配的条目。` : t`这张卡没有自带世界书。` }))
      } else {
        const rows2 = mode === 'state' ? stateRows : chatVarRows
        const hits = q ? rows2.filter(r => r.path.toLowerCase().includes(q) || String(r.value).toLowerCase().includes(q)) : rows2
        for (const r of hits) {
          list.append(node('button', {
            class: 'reader-item', type: 'button',
            onclick: () => detail.replaceChildren(
              node('h3', { text: r.path }),
              node('pre', { class: 'reader-text', text: String(r.value) }),
            ),
            text: r.path,
          }))
        }
        if (!hits.length) list.append(node('p', { class: 'hint', text: q ? t`没有匹配的变量。` : t`这个对话还没有变量。` }))
      }
    }

    const showEntry = r => detail.replaceChildren(
      node('h3', { text: r.title }),
      node('p', { class: 'hint', text: `${r.section}${r.constant ? t` · 常驻` : ''}${r.enabled ? '' : t` · 已停用`}` }),
      node('pre', { class: 'reader-text', text: r.text }),
    )

    search.addEventListener('input', () => { query = search.value; paint() })

    const tab = (key, label, count) => node('button', {
      class: `reader-tab${mode === key ? ' on' : ''}`, type: 'button',
      onclick: event => {
        mode = key
        for (const b of event.currentTarget.parentElement.children) b.classList.toggle('on', b === event.currentTarget)
        paint()
      },
      text: `${label}${count === undefined ? '' : `（${count}）`}`,
    })

    dialog.replaceChildren(node('form', { method: 'dialog', class: 'reader-form' }, [
      node('header', { class: 'reader-head' }, [
        node('h2', { text: t`终端资料阅读器 · ${card.name}` }),
        node('div', { class: 'reader-tabs' }, [
          tab('book', t`世界书`, rows.length),
          tab('state', t`MVU 变量`, stateRows.length),
          tab('vars', t`对话变量`, chatVarRows.length),
        ]),
        search,
        node('button', { class: 'btn', value: 'close', text: t`关闭` }),
      ]),
      node('div', { class: 'reader-main' }, [list, detail]),
    ]))
    paint()
  }

  return { open }
}
