/**
 * M0 结构测试：只校验包形状、预设声明与路径引用，不调用模型、不联网、不改 profile。
 * 运行：node --test tests/*.test.mjs
 */
import assert from 'node:assert/strict'
import { readFile, readdir, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * M0 已声明但刻意未收录的引用（M1 全量同步后应清空）。
 * 出现此表之外的缺失引用即视为构建回归。
 */
const PENDING_M1 = new Set([
  'scripts/bash/create-new-feature.sh',
  'skills/setup-speckit/SKILL.md',
  'skills/spec-asset-curation/SKILL.md',
  'skills/spec-retro/SKILL.md',
  'skills/speckit-code-review/references/acceptance-scenarios.md',
  'skills/speckit-execute/SKILL.md',
  'skills/speckit-implement/SKILL.md',
])

/** 从运行中的 DSH 安装借 `yaml`；缺失则跳过 YAML 断言而不是伪造通过。 */
async function loadYaml() {
  const roots = [process.env.DSH_PROFILE_DIR, process.env.DSH_INSTALL_DIR].filter(Boolean)
  for (const root of roots) {
    try {
      const require = createRequire(join(root, 'package.json'))
      return require('yaml')
    } catch {
      // 换下一个候选根继续找。
    }
  }
  return undefined
}

const yaml = await loadYaml()
const jsTag = [{ tag: 'tag:yaml.org,2002:js', resolve: (value) => ({ __jsExpr: value }) }]

async function readFrontmatter(file) {
  const text = (await readFile(file, 'utf8')).replace(/^\uFEFF/, '').replaceAll('\r\n', '\n')
  assert.ok(text.startsWith('---\n'), `${file} 缺少 frontmatter`)
  const end = text.indexOf('\n---\n', 4)
  assert.ok(end > 0, `${file} 的 frontmatter 未闭合`)
  const block = text.slice(4, end)
  const name = /^name:\s*(.+)$/m.exec(block)?.[1]?.trim()
  const description = /^description:\s*(.+)$/m.exec(block)?.[1]?.trim()
  return { name, description }
}

test('package.json 声明的 patch 文件都存在', async () => {
  const pkg = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'))
  assert.equal(pkg.name, 'dsh-speckit')
  assert.equal(pkg.type, 'module')
  const patches = pkg.dsh?.bundle?.patch
  assert.ok(Array.isArray(patches) && patches.length > 0, 'dsh.bundle.patch 必须非空')
  for (const patch of patches) {
    const info = await stat(join(packageRoot, patch))
    assert.ok(info.isFile(), `${patch} 不存在`)
  }
})

test('两个预设都可解析且只新增行', { skip: yaml === undefined && '找不到 yaml 模块' }, async () => {
  const files = ['presets/speckit.patch.yml', 'presets/speckit-reviewer.patch.yml']
  const ids = []
  for (const file of files) {
    const text = await readFile(join(packageRoot, file), 'utf8')
    const doc = yaml.parse(text, { customTags: jsTag })
    assert.ok(Array.isArray(doc), `${file} 顶层必须是 patch 数组`)
    for (const entry of doc) {
      assert.deepEqual(Object.keys(entry), ['insert'], `${file} 只允许 insert 补丁`)
      for (const row of entry.insert) {
        assert.equal(row.name, '@deepseek-ai/dsh-agent-preset')
        ids.push(row.config.id)
      }
    }
  }
  assert.deepEqual(ids, ['speckit', 'speckit-reviewer'])
})

test('主模式声明必需的行，审查模式不声明实施能力', { skip: yaml === undefined && '找不到 yaml 模块' }, async () => {
  const load = async (file) => {
    const doc = yaml.parse(await readFile(join(packageRoot, file), 'utf8'), { customTags: jsTag })
    return doc[0].insert[0].config
  }
  const main = await load('presets/speckit.patch.yml')
  const rows = new Set(main.plugins.map((row) => row.id))

  for (const required of ['speckit-root', 'persona', 'agent-instructions', 'tool-skill', 'tool-pwsh', 'tool-fs', 'worktree', 'tool-subagent']) {
    assert.ok(rows.has(required), `主模式缺少 ${required}`)
  }

  const skills = main.plugins.find((row) => row.id === 'speckit-skills')
  assert.equal(skills.name, '@deepseek-ai/dsh-skill-filesystem')
  assert.equal(skills.config.includeDefaultRoots, false, '预设技能不得混入全局根')
  assert.equal(skills.config.providerName, 'speckit')
  assert.match(String(skills.config.bundledSkillDir.__jsExpr), /skills/, '技能目录必须指向包内 skills/')

  const subagent = main.plugins.find((row) => row.id === 'tool-subagent')
  assert.deepEqual(subagent.config.allowedAgentPresets, ['speckit', 'speckit-reviewer'], '审查预设必须通过 allowlist 暴露')

  const reviewer = await load('presets/speckit-reviewer.patch.yml')
  const reviewerRows = new Set(reviewer.plugins.map((row) => row.id))
  for (const forbidden of ['worktree', 'tool-subagent', 'tool-jobs', 'tool-todo']) {
    assert.ok(!reviewerRows.has(forbidden), `审查模式不应声明 ${forbidden}`)
  }
})

test('技能目录名与 frontmatter 名一致且为 kebab-case', async () => {
  const dirs = await readdir(join(packageRoot, 'skills'), { withFileTypes: true })
  const names = dirs.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  assert.ok(names.length > 0, '没有收录任何技能')
  for (const dir of names) {
    assert.match(dir, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, `目录名 ${dir} 不是 kebab-case`)
    const { name, description } = await readFrontmatter(join(packageRoot, 'skills', dir, 'SKILL.md'))
    assert.equal(name, dir, `${dir}/SKILL.md 的 name 与目录名不一致`)
    assert.ok(description?.length > 0, `${dir}/SKILL.md 缺少 description`)
  }
})

test('技能内未残留点号技能名与仓库相对路径', async () => {
  const dirs = await readdir(join(packageRoot, 'skills'), { withFileTypes: true })
  for (const entry of dirs.filter((row) => row.isDirectory())) {
    const file = join(packageRoot, 'skills', entry.name, 'SKILL.md')
    const text = await readFile(file, 'utf8')
    assert.ok(!text.includes('speckit.'), `${entry.name}/SKILL.md 仍含点号技能名`)
    for (const leak of ['.specify/scripts/', '.specify/templates/', '.claude/skills/']) {
      assert.ok(!text.includes(leak), `${entry.name}/SKILL.md 仍含 ${leak}`)
    }
  }
})

test('SPECKIT_ROOT 引用除 M0 待补项外都能落到包内', async () => {
  const files = [
    'docs/agents/README.md',
    ...(await readdir(join(packageRoot, 'skills'), { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => `skills/${entry.name}/SKILL.md`),
  ]
  const seen = new Set()
  for (const file of files) {
    const text = await readFile(join(packageRoot, file), 'utf8')
    for (const match of text.matchAll(/\{\{SPECKIT_ROOT\}\}\/([A-Za-z0-9_\-./]+)/g)) {
      const target = match[1].replace(/#.*$/, '')
      seen.add(target)
      if (PENDING_M1.has(target)) continue
      const info = await stat(join(packageRoot, target)).catch(() => undefined)
      assert.ok(info, `${file} 引用了包内不存在的 ${target}`)
    }
  }
  assert.ok(seen.size > 0, '没有发现任何 SPECKIT_ROOT 引用，令牌替换可能没生效')
})

test('sync-manifest 记录的哈希与磁盘一致', async () => {
  const manifest = JSON.parse(await readFile(join(packageRoot, 'sync-manifest.json'), 'utf8'))
  assert.match(manifest.sourceRevision, /^[0-9a-f]{40}$|^unknown$/)
  assert.ok(manifest.files.length > 0)
  const { createHash } = await import('node:crypto')
  for (const row of manifest.files) {
    const bytes = await readFile(join(packageRoot, row.path))
    assert.equal(createHash('sha256').update(bytes).digest('hex'), row.sha256, `${row.path} 与 manifest 不一致，需重新 sync`)
  }
})
