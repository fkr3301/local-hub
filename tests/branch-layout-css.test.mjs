import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const css = readFileSync(path.join(here, '..', 'desktop', 'sidebar.css'), 'utf8')
const html = readFileSync(path.join(here, '..', 'desktop', 'sidebar.html'), 'utf8')

/** All declarations for a selector, in source order, ignoring media context. */
function declarationsFor(selector) {
  const stripped = css.replace(/\/\*.*?\*\//gs, '')
  const found = []
  for (const match of stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sel = match[1].trim().split(',').map(s => s.trim())
    if (!sel.includes(selector)) continue
    for (const decl of match[2].split(';')) {
      const [prop, ...rest] = decl.split(':')
      if (prop && rest.length) found.push([prop.trim(), rest.join(':').trim()])
    }
  }
  return found
}

test('the branch tree container is a flex column that grows to fill the panel', () => {
  const decls = Object.fromEntries(declarationsFor('#source-branches'))
  assert.equal(decls.display, 'flex', '#source-branches must be a flex container')
  assert.equal(decls['flex-direction'], 'column')
  assert.equal(decls.flex, '1', '#source-branches must grow; otherwise the canvas collapses')
  assert.ok(decls['min-height'], '#source-branches keeps a floor so the canvas never vanishes')
})

test('the tree host fills its container instead of using a fixed height', () => {
  const decls = Object.fromEntries(declarationsFor('#source-branches #tree'))
  assert.equal(decls.flex, '1', '#tree must grow with the panel')
  assert.equal(decls.height, 'auto', 'a fixed height would leave blank space below the canvas')
})

test('the workbench detail column does not scroll its own children away', () => {
  const decls = Object.fromEntries(declarationsFor('#workbench-detail'))
  assert.equal(decls.overflow, 'hidden', 'the tree canvas owns the scrolling, not the column')
})

test('the detail pane can shrink so it never squeezes the tree out of view', () => {
  const decls = Object.fromEntries(declarationsFor('#content.has-detail #detail-view'))
  assert.equal(decls['min-width'], '0')
})

test('the tree viewport has a usable minimum height', () => {
  const decls = Object.fromEntries(declarationsFor('.bt-viewport'))
  assert.equal(decls.flex, '1')
  assert.ok(decls['min-height'], 'the canvas keeps a floor even in a short window')
})

test('no stylesheet rule targets elements that no longer exist', () => {
  // The plan panel was replaced by cards inside the branch tree. Its markup is
  // gone, so leftover selectors are dead weight that can silently hide a real
  // regression when someone edits that part of the file again.
  assert.doesNotMatch(html, /id="plan-workspace"/)
  assert.doesNotMatch(html, /id="plan-panel"/)
  assert.doesNotMatch(css, /#plan-workspace/, 'dead #plan-workspace rules remain')
  assert.doesNotMatch(css, /#plan-panel/, 'dead #plan-panel rules remain')
})

test('the branch tree markup still exists and is a plain section', () => {
  assert.match(html, /<section id="source-branches"><div id="tree" class="tree"><\/div><\/section>/)
})

/* ---------------------------------------------------- resizable pane split */

test('the activity pane and the tree are separated by a draggable handle', () => {
  // The handle must sit directly after the pane so the collapsed-pane rule
  // (#activity-panel:not([open]) + .pane-splitter) can hide it.
  assert.match(
    html,
    /<\/details>\s*<div id="activity-splitter" class="pane-splitter"[^>]*>/,
    'the splitter must immediately follow the activity panel',
  )
})

test('the handle is operable without a mouse', () => {
  const handle = html.match(/<div id="activity-splitter"[^>]*>/)[0]
  assert.match(handle, /role="separator"/)
  assert.match(handle, /aria-orientation="horizontal"/)
  assert.match(handle, /tabindex="0"/, 'the handle must be reachable by keyboard')
  assert.match(handle, /aria-label="/, 'the handle must announce what it resizes')
})

test('the activity pane takes its height from the draggable variable', () => {
  const decls = Object.fromEntries(declarationsFor('#activity-panel'))
  assert.match(decls.height, /--activity-height/, 'the pane height must be driven by the splitter')
  assert.equal(decls.overflow, 'hidden', 'the pane clips rather than pushing the tree off screen')
})

test('a collapsed activity pane ignores the stored height', () => {
  const decls = Object.fromEntries(declarationsFor('#activity-panel:not([open])'))
  assert.equal(decls.height, 'auto', 'a collapsed pane is only its summary row')
})

test('the activity list grows with the pane instead of a fixed cap', () => {
  const decls = Object.fromEntries(declarationsFor('#activity-panel > #activity-list'))
  assert.equal(decls.flex, '1 1 auto', 'the list must absorb the pane height')
  assert.equal(decls['max-height'], 'none', 'a fixed cap would defeat resizing')
  assert.equal(decls.overflow, 'auto')
})

test('the splitter is a real grab target and hides when there is nothing to resize', () => {
  const decls = Object.fromEntries(declarationsFor('.pane-splitter'))
  assert.equal(decls.cursor, 'ns-resize')
  assert.equal(decls['touch-action'], 'none', 'dragging must not be hijacked by scrolling')
  const hidden = Object.fromEntries(declarationsFor('#activity-panel:not([open]) + .pane-splitter'))
  assert.equal(hidden.display, 'none')
})

test('the splitter module is loaded before the app wires it up', () => {
  const scripts = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map(m => m[1])
  assert.ok(scripts.includes('pane-splitter.js'), 'pane-splitter.js must be loaded')
  assert.ok(
    scripts.indexOf('pane-splitter.js') < scripts.indexOf('sidebar.js'),
    'the module must exist before sidebar.js uses it',
  )
})

test('history stays collapsed until the user opens it', () => {
  assert.match(html, /<details id="history-browser">/)
  assert.match(html, /<summary>历史对话/)
})

test('status notices share one prioritized stack', () => {
  assert.match(html, /<div id="status-stack" class="status-stack">/)
  assert.match(css, /#status-stack:has\(#service-banner:not\(\[hidden\]\)\) #completion-banner/)
  assert.match(css, /#status-stack:has\(#completion-banner:not\(\[hidden\]\)\) #change-notice/)
})

test('page mode exposes a compact workbench strip above the tree', () => {
  assert.match(html, /<nav id="platform-strip" class="platform-strip"[^>]*hidden>/)
  assert.match(css, /body\.page-mode #platform-strip/)
})

test('small interface text never drops below eleven pixels', () => {
  for (const selector of ['.node-meta', '.bt-card-meta', '.chip-meta', '.bt-hint', '.badge', '.event-meta']) {
    const declaration = Object.fromEntries(declarationsFor(selector))
    assert.equal(declaration['font-size'], '11px', `${selector} must remain readable`)
  }
})
