/** 接缝：插件包形态（无构建步骤、Host bundle patch、engines 声明）。 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const pluginDir = join(dirname(fileURLToPath(import.meta.url)), '..')

test('插件包声明无构建的 ESM Host 插件形态', async () => {
  const pkg = JSON.parse(await readFile(join(pluginDir, 'package.json'), 'utf8'))

  assert.equal(pkg.type, 'module')
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml')
  assert.match(pkg.engines?.dsh ?? '', />=0\.2\.2-rc\.1/)
  assert.match(pkg.engines?.dsh ?? '', /<0\.3\.0-0/)
  assert.equal(pkg.scripts?.build, undefined, '本插件无构建步骤')
  assert.equal(pkg.scripts?.test, 'node --test "tests/*.test.mjs"')
  assert.ok(existsSync(join(pluginDir, pkg.main)), `main 必须存在：${pkg.main}`)
  assert.ok(existsSync(join(pluginDir, 'src', 'index.js')))

  const patch = await readFile(join(pluginDir, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /central-agent/)
  assert.match(patch, /name: dsh-central-agent/)
})
