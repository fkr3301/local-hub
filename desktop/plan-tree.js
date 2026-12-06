/* Local plan branches over read-only platform sessions.
 *
 * Three node kinds live in one flat table:
 *   session — a real platform conversation. Never stored here; only referenced.
 *   plan    — a local plan card the user created. Local organisation only.
 *   result  — one recorded question/answer round of a platform session.
 *
 * Every node keeps a stable id, its parent, a monotonic creation order, and the
 * source session / source message ids it came from. Layout and ordering read the
 * creation order only, never `updatedAt`, so a new message cannot reshuffle the
 * tree. Nothing in this file talks to a platform: saving a plan never sends it.
 */
(() => {
  const STORE_KEY = 'plan-tree-v1'
  const MESSAGE_KEEP = 400

  const sessionNodeId = (platform, sessionId) => `s:${platform}:${sessionId}`
  const sessionKeyOf = (platform, sessionId) => `${platform}:${sessionId}`
  const newId = prefix => `${prefix}:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

  const emptyData = () => ({
    version: 1,
    seq: 0,
    nodes: {},
    current: {},
    paused: {},
    drafts: {},
    messages: {},
    deleted: [],
  })

  const fingerprintOf = message => `${message.role ?? ''}|${message.text ?? ''}|${message.at ?? ''}`

  class PlanTree {
    constructor(store, key = STORE_KEY) {
      this.store = store
      this.key = key
      this.failed = false
      let data = null
      try { data = JSON.parse(store.getItem(key) ?? 'null') } catch { data = null }
      if (!data || data.version !== 1 || typeof data.nodes !== 'object' || data.nodes === null) data = emptyData()
      for (const field of ['current', 'paused', 'drafts', 'messages', 'nodes']) {
        if (typeof data[field] !== 'object' || data[field] === null) data[field] = {}
      }
      if (!Array.isArray(data.deleted)) data.deleted = []
      if (!Number.isSafeInteger(data.seq) || data.seq < 0) data.seq = 0
      this.data = data
    }

    /* ---------------------------------------------------------------- storage */

    save() {
      try {
        const pending = this.store.setItem(this.key, JSON.stringify(this.data))
        this.failed = false
        if (pending && typeof pending.catch === 'function') pending.catch(() => { this.failed = true })
        return Promise.resolve(pending).catch(() => { this.failed = true })
      } catch {
        this.failed = true
        return Promise.reject(new Error('保存失败'))
      }
    }

    /* ------------------------------------------------------------------ nodes */

    get(id) { return this.data.nodes[id] ?? null }

    /** Direct children in creation order. Order is never re-derived from time. */
    children(parentId) {
      return Object.values(this.data.nodes)
        .filter(node => node.parentId === parentId)
        .sort((a, b) => a.order - b.order)
    }

    /** Every local descendant, in creation order. */
    descendants(id) {
      const out = []
      const walk = parentId => {
        for (const child of this.children(parentId)) { out.push(child); walk(child.id) }
      }
      walk(id)
      return out
    }

    /** Nearest session node id at or above a node, so a card can name its source. */
    sourceSessionKeyOf(node) {
      let current = node
      const guard = new Set()
      while (current && !guard.has(current.id)) {
        guard.add(current.id)
        if (current.sourceSessionKey) return current.sourceSessionKey
        current = current.parentId ? this.get(current.parentId) : null
      }
      return null
    }

    nextOrder() { this.data.seq += 1; return this.data.seq }

    /* ------------------------------------------------------------------ plans */

    /**
     * Create a plan card as a child of `parentId`, which may be a session card
     * or a result card. The branch starts exactly where the user clicked; it is
     * never re-hung on the newest result or on the session root.
     */
    createPlan({ parentId, title, change = '', steps = '', acceptance = '', sourceSessionKey, setCurrent = true, at = Date.now() }) {
      const name = String(title ?? '').trim()
      if (name === '') throw new Error('请填写计划名称')
      if (!parentId) throw new Error('缺少分支起点')
      const sessionKey = sourceSessionKey ?? this.sourceSessionKeyOf(this.get(parentId))
      if (!sessionKey) throw new Error('无法确定该计划所属的会话')
      const node = {
        id: newId('p'),
        kind: 'plan',
        parentId,
        order: this.nextOrder(),
        createdAt: at,
        sourceSessionKey: sessionKey,
        title: name,
        change: String(change ?? ''),
        steps: String(steps ?? ''),
        acceptance: String(acceptance ?? ''),
        createdFrom: parentId,
      }
      this.data.nodes[node.id] = node
      if (setCurrent) this.applyCurrent(sessionKey, node.id, at)
      return node
    }

    updatePlan(id, fields) {
      const node = this.get(id)
      if (!node || node.kind !== 'plan') return null
      for (const field of ['title', 'change', 'steps', 'acceptance']) {
        if (typeof fields[field] === 'string') node[field] = fields[field]
      }
      if (typeof fields.title === 'string' && fields.title.trim() !== '') node.title = fields.title.trim()
      return node
    }

    /* ---------------------------------------------------------- current plan */

    /** One current plan per source session; switching never moves old records. */
    applyCurrent(sessionKey, planId, at = Date.now()) {
      this.data.current[sessionKey] = { planId, at }
      delete this.data.paused[sessionKey]
    }

    setCurrent(sessionKey, planId, at = Date.now()) {
      const node = this.get(planId)
      if (!node || node.kind !== 'plan') throw new Error('只能把计划卡片设为当前计划')
      if (node.sourceSessionKey !== sessionKey) throw new Error('该计划不属于这个会话')
      this.applyCurrent(sessionKey, planId, at)
      return node
    }

    currentPlan(sessionKey) {
      if (this.data.paused[sessionKey]) return null
      const entry = this.data.current[sessionKey]
      if (!entry) return null
      const node = this.get(entry.planId)
      return node && node.kind === 'plan' ? node : null
    }

    currentEntry(sessionKey) { return this.data.current[sessionKey] ?? null }

    isPaused(sessionKey) { return Boolean(this.data.paused[sessionKey]) }

    /** Stop attributing new messages without forgetting which plan was current. */
    pause(sessionKey) { this.data.paused[sessionKey] = true }

    resume(sessionKey) {
      delete this.data.paused[sessionKey]
      const entry = this.data.current[sessionKey]
      if (entry && !this.get(entry.planId)) delete this.data.current[sessionKey]
    }

    /* ----------------------------------------------------------------- drafts */

    getDraft(parentId) {
      return this.data.drafts[parentId] ?? { title: '', change: '', steps: '', acceptance: '', setCurrent: true }
    }

    setDraft(parentId, draft) {
      this.data.drafts[parentId] = {
        title: String(draft.title ?? ''),
        change: String(draft.change ?? ''),
        steps: String(draft.steps ?? ''),
        acceptance: String(draft.acceptance ?? ''),
        setCurrent: draft.setCurrent !== false,
      }
      return this.save()
    }

    clearDraft(parentId) { delete this.data.drafts[parentId] }

    /* --------------------------------------------------------------- messages */

    /** Recorded source messages of a session, oldest first. */
    messagesOf(sessionKey) {
      const table = this.data.messages[sessionKey]
      if (!table) return []
      return Object.values(table).sort((a, b) => {
        const left = Number.isFinite(a.ordinal) ? a.ordinal : null
        const right = Number.isFinite(b.ordinal) ? b.ordinal : null
        if (left !== null && right !== null && left !== right) return left - right
        return (a.at ?? 0) - (b.at ?? 0)
      })
    }

    /**
     * Remember messages without attributing them, so old history stays out of a new plan.
     * `seenAt` is the arrival time we first learned about a message; it is what
     * separates genuine new activity from history that was merely backfilled.
     */
    markKnown(sessionKey, messages, seenAt = 0) {
      const table = (this.data.messages[sessionKey] ??= {})
      for (const message of messages ?? []) {
        if (!message || message.id === undefined || message.id === null) continue
        const id = String(message.id)
        const prior = table[id]
        table[id] = {
          id,
          ordinal: message.ordinal ?? prior?.ordinal ?? null,
          at: message.at ?? prior?.at ?? null,
          role: message.role ?? prior?.role ?? null,
          text: message.text ?? prior?.text ?? '',
          seenAt: prior?.seenAt ?? seenAt,
        }
      }
      this.trimMessages(sessionKey)
    }

    trimMessages(sessionKey) {
      const table = this.data.messages[sessionKey]
      if (!table) return
      const ids = Object.keys(table)
      if (ids.length <= MESSAGE_KEEP) return
      const ordered = this.messagesOf(sessionKey)
      for (const message of ordered.slice(0, ids.length - MESSAGE_KEEP)) delete table[message.id]
    }

    /* --------------------------------------------------------------- results */

    /**
     * Group a session's recorded messages into question/answer rounds. A round
     * starts at a user message; replies with no preceding question still form a
     * round so the gap can be reported instead of silently dropped.
     *
     * Messages a source marked as intermediate (`progress`) are kept apart on
     * `progress`, so a result card carries the reply rather than every working
     * note that led to it.
     */
    static turnsOf(messages) {
      const turns = []
      let current = null
      for (const message of messages) {
        if (!['user', 'assistant'].includes(message.role)) continue
        if (message.role === 'user') {
          current = { question: message, answers: [], progress: [] }
          turns.push(current)
        } else {
          if (!current) { current = { question: null, answers: [], progress: [] }; turns.push(current) }
          if (message.progress === true) current.progress.push(message)
          else current.answers.push(message)
        }
      }
      return turns
    }

    /** Result card that already owns any of these source message ids. */
    findResultByMessages(sessionKey, messageIds) {
      const wanted = new Set(messageIds.map(String))
      for (const node of Object.values(this.data.nodes)) {
        if (node.kind !== 'result' || node.sourceSessionKey !== sessionKey) continue
        if (node.messageIds.some(id => wanted.has(String(id)))) return node
      }
      return null
    }

    static resultStatus(turn, sessionStatus) {
      const hasAnswer = turn.answers.some(answer => String(answer.text ?? '').trim() !== '')
      if (!hasAnswer) return 'waiting'
      // "Completed" needs a reliable completion status from the platform, not just text.
      return sessionStatus === 'completed' ? 'completed' : 'replied'
    }

    /**
     * Progress of a plan card. Only the rounds recorded directly under this plan
     * count, so a plan forked from one of its results does not inflate its own
     * numbers; the fork reports its own progress instead.
     */
    planProgress(planId) {
      const results = this.children(planId).filter(node => node.kind === 'result')
      const answered = results.filter(node => node.status === 'replied' || node.status === 'completed')
      const latest = answered.reduce((best, node) => ((node.lastAt ?? 0) > (best?.lastAt ?? 0) ? node : best), null)
      return {
        results: results.length,
        answered: answered.length,
        waiting: results.filter(node => node.status === 'waiting').length,
        completed: results.filter(node => node.status === 'completed').length,
        latestReply: latest ? (latest.answers.at(-1)?.text ?? '') : '',
        latestAt: latest?.lastAt ?? null,
      }
    }

    /**
     * Fold platform message events into result cards.
     *
     * A card is created only for a round that is new to us and that arrived
     * after the plan became current. Replays, streaming updates and edits of a
     * message we already recorded update the existing card in place, and a
     * round that was already attributed keeps its original plan.
     */
    ingest(events, { sessionStatusOf = () => null } = {}) {
      const touched = new Set()
      let changed = false
      const bySession = new Map()
      for (const event of events ?? []) {
        if (!event || !event.message) continue
        const platform = event.platform
        const sessionId = event.sessionId
        if (typeof platform !== 'string' || typeof sessionId !== 'string') continue
        const sessionKey = sessionKeyOf(platform, sessionId)
        if (!bySession.has(sessionKey)) bySession.set(sessionKey, { platform, sessionId, status: event.status ?? null, messages: [] })
        const bucket = bySession.get(sessionKey)
        if (event.status) bucket.status = event.status
        // `event.at` is when the local journal observed the message, which is the
        // only clock that can be compared with "when the plan became current".
        bucket.messages.push({ ...event.message, seenAt: event.at ?? Date.now() })
      }

      for (const [sessionKey, bucket] of bySession) {
        const table = (this.data.messages[sessionKey] ??= {})
        const entry = this.data.current[sessionKey]
        const active = this.data.paused[sessionKey] ? null : (entry ? this.get(entry.planId) : null)
        const gate = entry?.at ?? null
        const fresh = new Set()
        for (const message of bucket.messages) {
          const id = String(message.id)
          const prior = table[id]
          const next = {
            id,
            ordinal: message.ordinal ?? prior?.ordinal ?? null,
            at: message.at ?? prior?.at ?? null,
            role: message.role ?? prior?.role ?? null,
            text: message.text ?? '',
            // An intermediate working note, not the reply that answers the round.
            progress: message.progress === true,
            // First sighting wins, so a later replay cannot make old history look new.
            seenAt: prior?.seenAt ?? message.seenAt,
          }
          if (!prior) fresh.add(id)
          if (!prior || fingerprintOf(prior) !== fingerprintOf(next)) { table[id] = next; changed = true }
        }
        this.trimMessages(sessionKey)

        const status = sessionStatusOf(sessionKey) ?? bucket.status
        for (const turn of PlanTree.turnsOf(this.messagesOf(sessionKey))) {
          // Progress notes belong to the round for matching, so a later note
          // updates the existing card instead of creating a duplicate.
          const ids = [turn.question?.id, ...turn.answers.map(answer => answer.id), ...turn.progress.map(note => note.id)]
            .filter(id => id !== undefined && id !== null).map(String)
          const existing = this.findResultByMessages(sessionKey, ids)
          const nextStatus = PlanTree.resultStatus(turn, status)
          const lastAt = turn.answers.at(-1)?.at ?? turn.progress.at(-1)?.at ?? turn.question?.at ?? null
          if (existing) {
            const before = JSON.stringify([existing.questionId, existing.questionText, existing.answers, existing.status, existing.messageIds, existing.progressCount])
            existing.questionId = turn.question ? String(turn.question.id) : null
            existing.questionText = turn.question ? turn.question.text ?? '' : null
            existing.questionAt = turn.question?.at ?? null
            existing.answers = turn.answers.map(answer => ({ id: String(answer.id), text: answer.text ?? '', at: answer.at ?? null }))
            existing.progressCount = turn.progress.length
            existing.messageIds = ids
            existing.status = nextStatus
            existing.lastAt = lastAt
            if (JSON.stringify([existing.questionId, existing.questionText, existing.answers, existing.status, existing.messageIds, existing.progressCount]) !== before) {
              touched.add(existing.id); changed = true
            }
            continue
          }
          // A round only becomes a card when it is new to us, a plan is current,
          // and it arrived after that plan was selected. Backfilled history is
          // never dumped into the current plan.
          if (!active || gate === null) continue
          const turnMessages = [turn.question, ...turn.answers, ...turn.progress].filter(Boolean)
          const isNew = turnMessages.some(message => fresh.has(String(message.id)))
          if (!isNew) continue
          const arrivedAfter = turnMessages.some(message => (table[String(message.id)]?.seenAt ?? 0) > gate)
          if (!arrivedAfter) continue
          const node = {
            id: newId('r'),
            kind: 'result',
            parentId: active.id,
            order: this.nextOrder(),
            createdAt: Date.now(),
            sourceSessionKey: sessionKey,
            sourceSessionId: bucket.sessionId,
            platform: bucket.platform,
            messageIds: ids,
            questionId: turn.question ? String(turn.question.id) : null,
            questionText: turn.question ? turn.question.text ?? '' : null,
            questionAt: turn.question?.at ?? null,
            answers: turn.answers.map(answer => ({ id: String(answer.id), text: answer.text ?? '', at: answer.at ?? null })),
            progressCount: turn.progress.length,
            status: nextStatus,
            lastAt,
          }
          this.data.nodes[node.id] = node
          touched.add(node.id)
          changed = true
        }
      }
      if (changed) this.save()
      return [...touched]
    }

    /** Refresh result statuses after a snapshot, without moving any card. */
    refreshStatuses(sessionKey, sessionStatus) {
      let changed = false
      for (const node of Object.values(this.data.nodes)) {
        if (node.kind !== 'result' || node.sourceSessionKey !== sessionKey) continue
        const hasAnswer = node.answers.some(answer => String(answer.text ?? '').trim() !== '')
        const next = !hasAnswer ? 'waiting' : sessionStatus === 'completed' ? 'completed' : 'replied'
        if (node.status !== next) { node.status = next; changed = true }
      }
      if (changed) this.save()
      return changed
    }

    /* ------------------------------------------------------- delete and undo */

    /**
     * What a delete would touch, so the UI can say it before acting. Only local
     * cards are ever affected; platform conversations are never removed.
     */
    impactOf(planId) {
      const node = this.get(planId)
      if (!node || node.kind !== 'plan') return null
      const below = this.descendants(planId)
      const promoted = this.children(planId)
      return {
        planId,
        title: node.title,
        parentId: node.parentId,
        results: below.filter(item => item.kind === 'result').length,
        subPlans: below.filter(item => item.kind === 'plan').length,
        promoted: promoted.map(item => ({ id: item.id, kind: item.kind, title: item.title ?? item.questionText ?? '' })),
        isCurrent: this.currentEntry(node.sourceSessionKey)?.planId === planId,
        sessionKey: node.sourceSessionKey,
      }
    }

    /**
     * Remove only the plan card. Its results and sub-branches re-attach to the
     * deleted plan's parent, keeping their own creation order values, so their
     * relative order is preserved and nothing is renumbered or re-sorted.
     */
    deletePlan(planId, at = Date.now()) {
      const node = this.get(planId)
      if (!node || node.kind !== 'plan') throw new Error('只能删除计划卡片')
      const promoted = this.children(planId)
      const sessionKey = node.sourceSessionKey
      const wasCurrent = this.currentEntry(sessionKey)?.planId === planId
      for (const child of promoted) child.parentId = node.parentId
      delete this.data.nodes[planId]
      if (wasCurrent) {
        delete this.data.current[sessionKey]
        this.data.paused[sessionKey] = true
      }
      this.data.deleted.push({
        at,
        node: JSON.parse(JSON.stringify(node)),
        promotedIds: promoted.map(child => child.id),
        wasCurrent,
        sessionKey,
      })
      if (this.data.deleted.length > 20) this.data.deleted.shift()
      this.save()
      return { promotedIds: promoted.map(child => child.id), wasCurrent, sessionKey }
    }

    canUndo() { return this.data.deleted.length > 0 }

    lastDeleted() { return this.data.deleted.at(-1) ?? null }

    /** Put the plan card back and restore every re-attached child to it. */
    undo() {
      const record = this.data.deleted.pop()
      if (!record) return null
      const node = record.node
      this.data.nodes[node.id] = node
      for (const id of record.promotedIds) {
        const child = this.data.nodes[id]
        if (child) child.parentId = node.id
      }
      if (record.wasCurrent) {
        this.data.current[record.sessionKey] = { planId: node.id, at: node.createdAt ?? Date.now() }
        delete this.data.paused[record.sessionKey]
      }
      this.save()
      return node
    }
  }

  // Publish on both targets: a vm sandbox exposes `window` but not `globalThis`,
  // while a plain Node import has no `window` at all.
  const target = typeof globalThis !== 'undefined' ? globalThis : window
  for (const scope of new Set([target, typeof window !== 'undefined' ? window : null].filter(Boolean))) {
    scope.PlanTree = PlanTree
    scope.planSessionNodeId = sessionNodeId
    scope.planSessionKeyOf = sessionKeyOf
    scope.planTreeTurns = PlanTree.turnsOf
  }
})()
