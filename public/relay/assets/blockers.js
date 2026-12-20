/**
 * Place pending requests as branches of the process turn that raised them.
 * These helpers only decide where a blocker belongs in a transcript; DOM
 * rendering and request answers stay in session.js.
 */

function idOf(value) {
  return value === undefined || value === null ? '' : String(value)
}

/** Find the tool call a pending request refers to, preferring the exact call id. */
export function pendingToolMessage(pending, messages) {
  if (!pending || !Array.isArray(messages)) return null
  const callId = idOf(pending.callId)
  if (callId !== '') {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index]
      if (!message || message.role !== 'tool') continue
      if (idOf(message.id) === callId || idOf(message.callId) === callId) return message
    }
  }
  const toolName = idOf(pending.toolName)
  if (toolName !== '') {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index]
      if (message?.role === 'tool' && idOf(message.name) === toolName) return message
    }
  }
  return null
}

function processContainsMessage(item, messageId) {
  if (item?.kind !== 'process' || !Array.isArray(item.entries)) return false
  return item.entries.some((entry) => entry?.kind === 'message' && idOf(entry.message?.id) === messageId)
}

/**
 * Pick the display item a pending request extends. In the compact transcript
 * that is the process card containing its tool call; in the linear transcript
 * it is the matching tool row. Requests without a tool anchor follow the most
 * recent process card so they still stay with the turn that stopped.
 */
export function pendingAnchorItem(displayItems, pending, messages) {
  if (!Array.isArray(displayItems)) return null
  const tool = pendingToolMessage(pending, messages)
  if (tool) {
    const messageId = idOf(tool.id)
    for (const item of displayItems) {
      if (processContainsMessage(item, messageId)) return item
    }
    for (const item of displayItems) {
      if (item?.kind === 'message' && idOf(item.message?.id) === messageId) return item
    }
  }
  for (let index = displayItems.length - 1; index >= 0; index -= 1) {
    if (displayItems[index]?.kind === 'process') return displayItems[index]
  }
  return null
}

function blockerItem(pending, anchor) {
  return {
    kind: 'blocker',
    id: `blocker:${idOf(pending.id)}`,
    pending,
    anchorId: anchor?.id ?? anchor?.message?.id ?? null,
    anchorKind: anchor?.kind ?? null,
  }
}

/**
 * Return a new display-item list with one blocker entry after each anchor.
 * Multiple blockers on the same anchor keep their incoming pending order.
 */
export function appendPendingBlockers(displayItems, pendingList, messages) {
  if (!Array.isArray(displayItems) || !Array.isArray(pendingList) || pendingList.length === 0) return displayItems
  const after = new Map()
  const orphans = []
  for (const pending of pendingList) {
    if (!pending || typeof pending !== 'object') continue
    const anchor = pendingAnchorItem(displayItems, pending, messages)
    if (!anchor) {
      orphans.push(pending)
      continue
    }
    let group = after.get(anchor)
    if (!group) {
      group = []
      after.set(anchor, group)
    }
    group.push(pending)
  }
  const out = []
  for (const item of displayItems) {
    out.push(item)
    const group = after.get(item)
    if (group) for (const pending of group) out.push(blockerItem(pending, item))
  }
  for (const pending of orphans) out.push(blockerItem(pending, null))
  return out
}
