/**
 * 票 26 客户端入口接缝：插件包声明 `dsh.client`（platform web）、客户端源码入口、
 * 纯视图模型与可选的构建脚本。本票不安装、不构建产物入库，因此这里只断言包与源码形态，
 * 不加载 React、不渲染、不验证真实 DSH Web。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const pluginDir = join(dirname(fileURLToPath(import.meta.url)), '..')

async function readText(relative) {
  return readFile(join(pluginDir, relative), 'utf8')
}

test('插件包声明 Web 客户端入口与可选构建脚本，Host 侧仍是无构建 ESM', async () => {
  const pkg = JSON.parse(await readText('package.json'))
  assert.deepEqual(pkg.dsh?.client?.platform, 'web')
  assert.equal(Array.isArray(pkg.dsh?.client?.inject), true)
  assert.equal(pkg.exports?.['./client'], './lib/client.js')
  assert.equal(pkg.scripts?.build, 'node build.mjs')
  assert.equal(pkg.scripts?.test, 'node --test "tests/*.test.mjs"')
  assert.equal(pkg.type, 'module')
  // task-4：bundle 现在同时应用宿主行与中枢 preset 两层 patch；字符串/数组形态都合法。
  const patches = Array.isArray(pkg.dsh?.bundle?.patch)
    ? pkg.dsh.bundle.patch
    : [pkg.dsh?.bundle?.patch]
  assert.deepEqual(patches, ['./cordis.patch.yml', './presets/central-hub.patch.yml'])
  assert.ok(existsSync(join(pluginDir, 'build.mjs')), '缺少客户端构建脚本 build.mjs')
  assert.ok(existsSync(join(pluginDir, 'src', 'index.js')), 'Host 入口必须存在')
  assert.ok(existsSync(join(pluginDir, 'src', 'client.js')), '缺少客户端源码入口 src/client.js')
  assert.equal(pkg.files.includes('lib'), true, '打包文件需包含构建后的客户端产物目录')
})

test('客户端入口是薄注册层：只做 slots 注册并调用纯视图模型/传输层', async () => {
  const source = await readText('src/client.js')
  assert.match(source, /export const inject/)
  assert.match(source, /export function apply\(ctx\)/)
  assert.match(source, /from '\.\/client-view\.js'/)
  assert.match(source, /from '\.\/client-data\.js'/)
  assert.match(source, /slots\.register/)
  // UX 纠偏（task-15）：面板只做只读辅助，不再引入新建任务/跟进/回答的写入口。
  assert.doesNotMatch(source, /buildSubmitRequest|buildFollowupRequest|buildAnswerRequest/)
  assert.doesNotMatch(source, /node:/, '客户端入口不得导入 Node 内置模块')
  assert.doesNotMatch(source, /from 'node:/)
})

test('视图模型是纯模块，不导入 React、不联网、无第三方依赖', async () => {
  const source = await readText('src/client-view.js')
  assert.doesNotMatch(source, /^\s*import\s/m, '视图模型不得有 import')
  assert.doesNotMatch(source, /\brequire\s*\(/)
  assert.doesNotMatch(source, /\bfetch\s*\(/)
  assert.doesNotMatch(source, /\bdocument\./)
})

test('构建脚本产出 DSH 客户端模块格式；lib/client.js 预构建入库供 Git 直接加载', async () => {
  const build = await readText('build.mjs')
  assert.match(build, /esbuild/)
  assert.match(build, /__ModuleLoader__/)
  assert.match(build, /dsh-central-agent/)
  assert.match(build, /src\/client\.js|'src',\s*'client\.js'|client\.js/)
  // rc.4 Git 加载约定：预构建 lib/client.js 入库（见 docs/plugin-development.md），
  // 插件 .gitignore 不得再忽略 lib/。
  const gitignore = await readText('.gitignore').catch(() => '')
  assert.doesNotMatch(gitignore, /^\s*lib\/?\s*$/m, 'lib/ 不得被忽略：预构建产物随源码入库')
  assert.ok(existsSync(join(pluginDir, 'lib', 'client.js')), '缺少预构建产物 lib/client.js（运行 node build.mjs 生成）')
  const bundle = await readText('lib/client.js')
  assert.match(bundle, /__ModuleLoader__\.load\(/)
  assert.match(bundle, /dsh-central-agent/)
})

test('README 记录客户端入口、数据来源路由、状态映射与未实现项', async () => {
  const readme = await readText('README.md')
  assert.match(readme, /## 客户端面板（票 26）/)
  assert.match(readme, /dsh\.client/)
  assert.match(readme, /\/api\/central-agent\/tasks/)
  assert.match(readme, /saved.{0,8}admitted.{0,8}seen.{0,8}processed/s)
  assert.match(readme, /未验证|未实现|限制/)
})
