import { RANK } from './attention.mjs'

const LABELS = {
  codex: 'Codex',
  dsh: 'DSH',
  qoder: 'Qoder',
  workbuddy: 'WorkBuddy',
}

const rankOf = level => RANK[level] ?? 0

function compareNodes(left, right) {
  return rankOf(right.aggregate.level) - rankOf(left.aggregate.level)
    || Number(right.aggregate.running > 0) - Number(left.aggregate.running > 0)
    || (right.updatedAt ?? 0) - (left.updatedAt ?? 0)
    || String(left.title).localeCompare(String(right.title), 'zh-CN')
}

function aggregateNode(node) {
  for (const child of node.children) aggregateNode(child)
  const ownAttention = node.attention ? 1 : 0
  const ownRunning = node.status === 'running' ? 1 : 0
  const totals = node.children.reduce((sum, child) => ({
    total: sum.total + child.aggregate.total,
    attentionCount: sum.attentionCount + child.aggregate.attentionCount,
    running: sum.running + child.aggregate.running,
    rank: Math.max(sum.rank, child.aggregate.rank),
    level: rankOf(child.aggregate.level) > rankOf(sum.level) ? child.aggregate.level : sum.level,
  }), {
    total: 1,
    attentionCount: ownAttention,
    running: ownRunning,
    rank: rankOf(node.attention?.level),
    level: node.attention?.level ?? null,
  })

  node.aggregate = {
    total: totals.total,
    attentionCount: totals.attentionCount,
    running: totals.running,
    rank: totals.rank,
    level: totals.level,
  }
  node.depth = node.parentKey === null ? 0 : node.depth
  node.children.sort(compareNodes)
  return node.aggregate
}

function cycleKeys(nodes) {
  const cycles = new Set()
  for (const start of nodes.values()) {
    const path = []
    const positions = new Map()
    let current = start
    while (current && !positions.has(current.key)) {
      positions.set(current.key, path.length)
      path.push(current.key)
      current = current.parentKey === null ? null : nodes.get(current.parentKey)
    }
    if (current === undefined || current === null) continue
    const startAt = positions.get(current.key)
    for (const key of path.slice(startAt)) cycles.add(key)
  }
  return cycles
}

function buildPlatform(platform, rows) {
  const nodes = new Map()
  for (const row of rows) {
    const key = `${platform}:${row.id}`
    if (nodes.has(key)) continue
    nodes.set(key, {
      ...row,
      key,
      parentKey: typeof row.parentId === 'string' && row.parentId !== '' ? `${platform}:${row.parentId}` : null,
      branchType: 'main',
      children: [],
      depth: 0,
    })
  }

  for (const key of cycleKeys(nodes)) {
    const node = nodes.get(key)
    node.orphanReason = 'cycle'
    node.originalParentKey = node.parentKey
    node.parentKey = null
  }

  const roots = []
  for (const node of nodes.values()) {
    if (node.parentKey !== null && node.parentKey !== node.key && nodes.has(node.parentKey)) {
      node.branchType = 'assistant'
      nodes.get(node.parentKey).children.push(node)
    } else {
      if (node.parentKey) { node.orphanReason = 'missing-parent'; node.originalParentKey = node.parentKey }
      node.parentKey = null
      node.branchType = 'main'
      roots.push(node)
    }
  }

  const setDepths = (node, depth) => {
    node.depth = depth
    for (const child of node.children) setDepths(child, depth + 1)
  }
  for (const root of roots) {
    setDepths(root, 0)
    aggregateNode(root)
  }
  roots.sort(compareNodes)

  const counts = roots.reduce((sum, node) => ({
    total: sum.total + node.aggregate.total,
    running: sum.running + node.aggregate.running,
    attention: sum.attention + node.aggregate.attentionCount,
    rank: Math.max(sum.rank, node.aggregate.rank),
    level: rankOf(node.aggregate.level) > rankOf(sum.level) ? node.aggregate.level : sum.level,
  }), { total: 0, running: 0, attention: 0, rank: 0, level: null })

  return {
    id: platform,
    label: LABELS[platform] ?? rows[0]?.platformLabel ?? platform,
    sessions: roots,
    counts: { total: counts.total, running: counts.running, attention: counts.attention },
    attention: counts.level === null ? null : { level: counts.level, rank: counts.rank },
  }
}

export function buildObservationTree(sessions) {
  const grouped = new Map()
  for (const session of Array.isArray(sessions) ? sessions : []) {
    if (session === null || typeof session !== 'object') continue
    const platform = typeof session.platform === 'string' ? session.platform.trim() : ''
    const id = typeof session.id === 'string' ? session.id.trim() : ''
    if (platform === '' || id === '') continue
    if (!grouped.has(platform)) grouped.set(platform, [])
    grouped.get(platform).push({ ...session, platform, id })
  }

  const platforms = [...grouped.entries()]
    .map(([platform, rows]) => buildPlatform(platform, rows))
    .sort((left, right) => rankOf(right.attention?.level) - rankOf(left.attention?.level)
      || right.counts.running - left.counts.running
      || right.counts.total - left.counts.total
      || left.label.localeCompare(right.label, 'zh-CN'))

  const counts = platforms.reduce((sum, platform) => ({
    platforms: sum.platforms + 1,
    total: sum.total + platform.counts.total,
    running: sum.running + platform.counts.running,
    attention: sum.attention + platform.counts.attention,
  }), { platforms: 0, total: 0, running: 0, attention: 0 })

  return { at: Date.now(), platforms, counts }
}
