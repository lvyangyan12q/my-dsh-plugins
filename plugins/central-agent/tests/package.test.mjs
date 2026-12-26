/** 接缝：插件包形态（无构建步骤、Host bundle patch、engines 声明）。 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const pluginDir = join(dirname(fileURLToPath(import.meta.url)), '..')

test('插件包声明无构建的 ESM Host 插件形态（客户端构建是可选步骤）', async () => {
  const pkg = JSON.parse(await readFile(join(pluginDir, 'package.json'), 'utf8'))

  assert.equal(pkg.type, 'module')
  // task-4：bundle 现在同时应用宿主行（cordis.patch.yml）与中枢 preset（presets/*.patch.yml）。
  // 字符串与数组两种 manifest 形态都合法；这里校验实际声明的每一层都存在。
  const patches = Array.isArray(pkg.dsh?.bundle?.patch)
    ? pkg.dsh.bundle.patch
    : [pkg.dsh?.bundle?.patch]
  assert.deepEqual(patches, ['./cordis.patch.yml', './presets/central-hub.patch.yml'])
  for (const patchPath of patches) {
    assert.ok(existsSync(join(pluginDir, patchPath)), `bundle patch 必须存在：${patchPath}`)
  }
  assert.match(pkg.engines?.dsh ?? '', />=0\.2\.2-rc\.1/)
  assert.match(pkg.engines?.dsh ?? '', /<0\.5\.0-0/)
  // 0.3.0-rc.4 必须落在声明范围内（semver 预发布按 includePrerelease 匹配），否则 DSH 兼容门禁会拒绝加载。
  const range = pkg.engines?.dsh ?? ''
  assert.match(range, />=\s*0\.2\.2-rc\.1/)
  assert.match(range, /<\s*0\.5\.0-0/)
  // Host 入口仍是直接可加载的 ESM；build 只用于可选的 Web 客户端 bundle。
  assert.equal(pkg.main, 'src/index.js')
  assert.equal(pkg.scripts?.build, 'node build.mjs')
  assert.equal(pkg.scripts?.test, 'node --test "tests/*.test.mjs"')
  assert.ok(existsSync(join(pluginDir, pkg.main)), `main 必须存在：${pkg.main}`)
  assert.ok(existsSync(join(pluginDir, 'src', 'index.js')))

  const patch = await readFile(join(pluginDir, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /central-agent/)
  assert.match(patch, /name: dsh-central-agent/)
})
