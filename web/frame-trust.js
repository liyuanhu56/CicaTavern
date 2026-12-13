// Cards the player trusts with this page's own origin (卡片界面权限 → 信任这张卡（同源）). Careful: a card's frame given
// this origin can read this page, its storage and the local API, so it is off unless the player turns it on, by card id,
// on this device. A card inside a frame that draws its own window in a frame of its own (堕天特区 V1.7's terminal reads
// `contentWindow.DTCard`) needs it: two opaque origins are never the same origin, so that frame would be cross-origin.
const KEY = 'agent-tavern:trusted-cards'
// The most ids kept: old ones are forgotten, and a card forgotten is trusted again only by asking for it.
const MOST = 200

function kept() {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(list) ? list.filter(id => typeof id === 'string' && id) : []
  } catch {
    return []
  }
}

export const cardTrusted = id => typeof id === 'string' && Boolean(id) && kept().includes(id)

export function setCardTrusted(id, trusted) {
  if (typeof id !== 'string' || !id) return
  const list = kept().filter(keptId => keptId !== id)
  if (trusted) list.push(id)
  localStorage.setItem(KEY, JSON.stringify(list.slice(-MOST)))
}
