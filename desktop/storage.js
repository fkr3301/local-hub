(() => {
  const legacyKeys = ['work-observation-sidebar-v1', 'work-observation-review-v1']
  class ObservationStore {
    constructor(db, cache) { this.db = db; this.cache = cache; this.pending = Promise.resolve(); this.failed = false }
    static async open() {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('work-observation', 1)
        request.onupgradeneeded = () => request.result.createObjectStore('records')
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
        request.onblocked = () => reject(Error('数据库升级被其他窗口阻塞，请关闭其他观察台窗口'))
      })
      const cache = new Map()
      await new Promise((resolve, reject) => {
        const tx = db.transaction('records', 'readwrite'), table = tx.objectStore('records')
        const request = table.openCursor()
        request.onsuccess = () => {
          const cursor = request.result
          if (cursor) { cache.set(cursor.key, cursor.value); cursor.continue(); return }
          try { for (const key of legacyKeys) {
            if (cache.has(key)) continue
            const value = localStorage.getItem(key)
            if (value !== null) { JSON.parse(value); table.put(value, key); cache.set(key, value) }
          } } catch (error) { tx.abort(); reject(error) }
        }
        tx.oncomplete = resolve
        tx.onerror = tx.onabort = () => reject(tx.error || Error('迁移失败'))
      })
      // Legacy values are retained as a rollback copy; subsequent writes only use IDB.
      return new ObservationStore(db, cache)
    }
    getItem(key) { return this.cache.get(key) ?? null }
    setItem(key, value) {
      this.cache.set(key, value)
      this.pending = this.pending.catch(() => {}).then(() => new Promise((resolve, reject) => {
        const tx = this.db.transaction('records', 'readwrite')
        tx.objectStore('records').put(value, key)
        tx.oncomplete = () => { this.failed = false; resolve() }
        tx.onerror = tx.onabort = () => { this.failed = true; window.dispatchEvent(new Event('observation-storage-error')); reject(tx.error || Error('保存失败')) }
      }))
      this.pending.catch(() => {})
      return this.pending
    }
    flush() { return this.pending }
  }
  window.ObservationStore = ObservationStore
})()
