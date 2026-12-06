/* Draggable divider that resizes the global activity pane.
 *
 * The pane keeps an explicit height through a CSS custom property; the main
 * conversation below it is a flex child that absorbs whatever is left, so a
 * single handle stretches both panes at once. The chosen height is persisted
 * through the existing local store and restored on restart.
 */
(() => {
  const KEY = 'work-observation-pane-v1'

  const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max))

  class PaneSplitter {
    /**
     * @param handle  the drag handle element
     * @param pane    the element whose height the handle controls
     * @param host    the flex column both panes live in
     * @param store   ObservationStore used for persistence
     * @param options { name, variable, fallback, min, reserve }
     */
    constructor({ handle, pane, host, store, name = 'activity', variable = '--activity-height', fallback = 340, min = 120, reserve = 200 }) {
      this.handle = handle
      this.pane = pane
      this.host = host
      this.store = store
      this.name = name
      this.variable = variable
      this.fallback = fallback
      this.min = min
      this.reserve = reserve
      this.height = fallback
      this.drag = null
      if (!handle || !pane || !host) return
      this.restore()
      this.bind()
    }

    /** The tallest the pane may get while the tree keeps a usable height. */
    max() {
      const available = this.host.clientHeight - this.reserve - (this.handle.offsetHeight || 0)
      return Math.max(this.min, available)
    }

    apply(height, { persist = false } = {}) {
      const next = Math.round(clamp(Number(height) || this.fallback, this.min, this.max()))
      this.height = next
      this.pane.style.setProperty(this.variable, `${next}px`)
      this.handle.setAttribute('aria-valuenow', String(next))
      this.handle.setAttribute('aria-valuemin', String(this.min))
      this.handle.setAttribute('aria-valuemax', String(Math.round(this.max())))
      if (persist) this.save()
      return next
    }

    restore() {
      let saved = null
      try { saved = JSON.parse(this.store?.getItem(KEY) ?? '{}')[this.name] } catch { saved = null }
      this.apply(Number.isFinite(saved) ? saved : this.fallback)
    }

    save() {
      try {
        const pending = this.store?.setItem(KEY, JSON.stringify({ [this.name]: this.height }))
        pending?.catch?.(() => {})
      } catch { /* a full disk must not break resizing */ }
    }

    bind() {
      const handle = this.handle
      const body = handle.ownerDocument?.body

      handle.addEventListener('pointerdown', event => {
        if (event.button !== undefined && event.button !== 0) return
        this.drag = { y: event.clientY, height: this.height }
        handle.setPointerCapture?.(event.pointerId)
        handle.classList.add('dragging')
        body?.classList?.add('pane-dragging')
        event.preventDefault?.()
      })

      handle.addEventListener('pointermove', event => {
        if (!this.drag) return
        this.apply(this.drag.height + (event.clientY - this.drag.y))
      })

      const stop = () => {
        if (!this.drag) return
        this.drag = null
        handle.classList.remove('dragging')
        body?.classList?.remove('pane-dragging')
        this.save()
      }
      handle.addEventListener('pointerup', stop)
      handle.addEventListener('pointercancel', stop)

      // Double click returns the pane to its default height.
      handle.addEventListener('dblclick', () => this.apply(this.fallback, { persist: true }))

      handle.addEventListener('keydown', event => {
        const step = event.shiftKey ? 60 : 20
        if (event.key === 'Home') { this.apply(this.min, { persist: true }); event.preventDefault?.(); return }
        if (event.key === 'End') { this.apply(this.max(), { persist: true }); event.preventDefault?.(); return }
        const moves = { ArrowUp: -step, ArrowDown: step, PageUp: -120, PageDown: 120 }
        if (!(event.key in moves)) return
        this.apply(this.height + moves[event.key], { persist: true })
        event.preventDefault?.()
      })

      // Keep the pane inside the window when the panel itself is resized.
      new ResizeObserver(() => this.apply(this.height)).observe(this.host)
    }
  }

  window.PaneSplitter = PaneSplitter
})()
