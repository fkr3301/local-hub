import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const main = path.join(root, 'desktop', 'main.mjs')
const args = process.env.QODERCN_CLI === '1' ? ['--no-sandbox', main, '--smoke-test'] : [main, '--smoke-test']

test('Electron creates a right-edge window and loads the isolated sidebar renderer', async () => {
  const child = spawn(electronPath, args, {
    cwd: root,
    env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: 'true' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })

  const result = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`Electron smoke test timed out\n${stderr}`))
    }, 30000)
    child.on('error', error => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('exit', code => {
      clearTimeout(timer)
      if (code !== 0) reject(new Error(`Electron exited with ${code}\n${stderr}`))
    })
    child.stdout.on('data', () => {
      const match = /SMOKE_RESULT:(\{.*\})/u.exec(stdout)
      if (match !== null) resolve(JSON.parse(match[1]))
    })
  })

  assert.equal(result.loaded, true)
  assert.equal(result.isolated, true)
  assert.equal(result.handleRightEdge, true)
  assert.equal(result.panelRightEdge, true)
  assert.equal(result.aboveTaskbar, true)
  assert.equal(result.stableWidth, true)
  assert.equal(result.expandable, true)
  assert.equal(result.pageFillsWorkArea, true)
  assert.equal(result.restoresSidebar, true)
  assert.ok(result.bounds.restored.y + result.bounds.restored.height <= result.bounds.area.y + result.bounds.area.height)
})
