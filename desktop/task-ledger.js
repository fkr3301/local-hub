/* Personal review state is separate from the read-only agent transcripts. */
(() => {
  const keyOf = n => `${n.platform}:${n.id}`
  function fingerprint(node) {
    const brief = value => value ? [value.id || '', value.at || '', value.text || ''] : null
    const text = JSON.stringify([node.status, node.contentHash || null, brief(node.summary?.user), brief(node.summary?.assistant)])
    let hash = 2166136261
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619)
    return (hash >>> 0).toString(16) + ':' + text.length
  }
  class TaskLedger {
    constructor(storage, key = 'work-observation-review-v1') {
      this.storage = storage; this.key = key; this.failed = false
      try { this.data = JSON.parse(storage.getItem(key) || 'null') } catch { this.data = null }
      this.upgrade = this.data?.version === 1
      if (!this.data || ![1,2].includes(this.data.version) || !this.data.items) this.data = { version: 2, initialized: false, includeHistory: false, items: {} }
    }
    persist() { try { const pending = this.storage.setItem(this.key, JSON.stringify(this.data)); pending?.catch(() => { this.failed = true }); this.failed = false } catch { this.failed = true } }
    sync(nodes) {
      if (!nodes.length) return
      let changed = false
      const baseline = !this.data.initialized || this.upgrade
      for (const node of nodes) {
        const key = keyOf(node), rev = fingerprint(node), old = this.data.items[key]
        if (!old) { this.data.items[key] = { rev, hash: node.contentHash, changed: !baseline, eligible: !baseline || this.data.includeHistory, handled: false, note: '' }; changed = true }
        else if (this.upgrade) { old.rev = rev; old.hash = node.contentHash; changed = true }
        else if (old.rev !== rev) { old.changed ||= old.hash !== node.contentHash; old.hash = node.contentHash; old.rev = rev; old.eligible = true; old.handled = false; changed = true }
      }
      if (baseline) { this.data.initialized = true; changed = true }
      this.upgrade = false; this.data.version = 2
      if (changed) this.persist()
    }
    rebaseline(nodes) {
      for(const node of nodes){
        const record=this.data.items[keyOf(node)]
        if(record){record.rev=fingerprint(node);record.hash=node.contentHash;record.changed=false;record.eligible=false}
      }
      this.persist()
    }
    info(node) {
      const record = this.data.items[keyOf(node)] || {}
      const actionable = ['completed','waiting','blocked','failed','interrupted'].includes(node.status)
      const handled = Boolean(record.handled && record.rev === fingerprint(node))
      const pending = actionable && Boolean(record.eligible) && !handled
      let label = node.status === 'running' ? 'AI 工作中' : node.status === 'completed' ? (pending ? '待我处理' : handled ? '已处理' : '历史结果') : ['waiting','blocked'].includes(node.status) ? (handled ? '已处理' : '等待我确认') : ['failed','interrupted'].includes(node.status) ? (handled ? '已处理' : '需要检查') : '状态待核实'
      const next = record.note || (handled ? '本次结果已处理' : node.status === 'running' ? '等待 AI 更新' : node.status === 'completed' ? '查看结果并验收' : ['waiting','blocked'].includes(node.status) ? '查看等待事项并回复' : ['failed','interrupted'].includes(node.status) ? '查看异常并决定下一步' : '核实当前进展')
      return { pending, handled, label, next, note: record.note || '', revision: fingerprint(node) }
    }
    handle(node, value) {
      this.sync([node]); const record = this.data.items[keyOf(node)]
      record.eligible = true; record.handled = value; this.persist()
    }
    setNote(node, text) {
      const record = this.data.items[keyOf(node)]
      if (!record) return
      record.note = String(text).slice(0, 2000); this.persist()
    }
  }
  window.TaskLedger = TaskLedger
})()
