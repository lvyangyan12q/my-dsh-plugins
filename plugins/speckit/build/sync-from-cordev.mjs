#!/usr/bin/env node
/**
 * 从 co-dev 生成 DSH 包内 payload。
 *
 * 单一事实源是 co-dev。本脚本只做三件事：复制、改名（点号 → 短横线）、
 * 把项目相对路径换成 SPECKIT_ROOT 令牌。不新增流程语义，不改写规则内容。
 *
 * 用法：
 *   node build/sync-from-cordev.mjs [--source <co-dev 根目录>]
 * 环境变量：SPECKIT_SOURCE 可替代 --source。
 */
import { createHash } from 'node:crypto'
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** M0 收录范围。M1 起改为按 co-dev release manifest 全量收录。 */
const SKILLS = ['using-speckit', 'speckit.specify', 'ask-speckit', 'output-design']
const SCRIPTS = ['powershell/create-new-feature.ps1', 'powershell/common.ps1']
const TEMPLATES = ['spec-template.md', 'checklist-template.md']
const DOCS = ['agents/README.md']

/** 只替换仍然指向仓库内路径的引用；令牌由会话内的 SPECKIT_ROOT 展开。 */
const PATH_TOKENS = [
  ['.specify/scripts/', '{{SPECKIT_ROOT}}/scripts/'],
  ['.specify/templates/', '{{SPECKIT_ROOT}}/templates/'],
  ['.claude/skills/', '{{SPECKIT_ROOT}}/skills/'],
  ['docs/agents/', '{{SPECKIT_ROOT}}/docs/agents/'],
]

/** 参与改写的文本扩展名；其余按二进制原样复制。 */
const TEXT = new Set(['.md', '.ps1', '.sh', '.py', '.json', '.yaml', '.yml', '.txt'])

/** 入口技能点号改名，避免与 DSH 的 kebab-case 技能名规则冲突。 */
function renameSkill(name) {
  return name.replace(/^speckit\./, 'speckit-')
}

function transform(text) {
  let out = text.replaceAll('speckit.', 'speckit-')
  for (const [from, to] of PATH_TOKENS) out = out.replaceAll(from, to)
  // 文档搬到包内后，原来的 ../.. 相对层级失效，令牌本身就是绝对路径。
  out = out.replace(/(?:\.\.\/)+(\{\{SPECKIT_ROOT\}\})/g, '$1')
  return out
}

/**
 * create-new-feature.ps1 从仓库根的 `.specify/templates` 取模板。
 * 项目未安装 Speckit 时回退到包内模板，保持"模式不依赖项目铺设文件"。
 */
function patchCreateFeatureScript(text) {
  const anchor = "$template = Join-Path $repoRoot '.specify/templates/spec-template.md'"
  const lines = text.split(/\r?\n/)
  const index = lines.findIndex((line) => line.trim() === anchor)
  if (index === -1) {
    throw new Error('create-new-feature.ps1 的模板定位段已变化；先核对来源再更新本补丁。')
  }
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  lines.splice(index + 1, 0,
    'if (-not (Test-Path -LiteralPath $template) -and $env:SPECKIT_ROOT) {',
    "    $template = Join-Path $env:SPECKIT_ROOT 'templates/spec-template.md'",
    '}',
  )
  return lines.join(eol)
}

const sha256 = async (text) => createHash('sha256').update(text).digest('hex')

async function walk(dir) {
  const out = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await walk(path)))
    else if (entry.isFile()) out.push(path)
  }
  return out
}

/** 复制单个文件：文本走 transform，二进制原样。 */
async function copyFile(from, to, { patch } = {}) {
  const raw = await readFile(from)
  const isText = TEXT.has(extname(from).toLowerCase())
  const text = isText ? raw.toString('utf8') : undefined
  let payload = raw
  if (text !== undefined) {
    const next = patch === 'create-feature' ? patchCreateFeatureScript(text) : transform(text)
    payload = Buffer.from(next, 'utf8')
  }
  await mkdir(dirname(to), { recursive: true })
  await writeFile(to, payload)
  return { target: to, sha256: createHash('sha256').update(payload).digest('hex') }
}

async function main() {
  const flagAt = process.argv.indexOf('--source')
  const source = resolve(flagAt > -1 ? process.argv[flagAt + 1] : (process.env.SPECKIT_SOURCE ?? 'E:/work/project/co-dev'))
  const claudeSkills = join(source, '.claude', 'skills')
  const specifyScripts = join(source, '.specify', 'scripts')
  const templates = join(source, '.specify', 'templates')
  const docs = join(source, 'docs')

  for (const dir of ['skills', 'scripts', 'templates', 'docs']) {
    await rm(join(packageRoot, dir), { recursive: true, force: true })
  }

  const files = []

  for (const name of SKILLS) {
    const from = join(claudeSkills, name)
    const to = join(packageRoot, 'skills', renameSkill(name))
    await cp(from, to, {
      recursive: true,
      filter: (src) => !src.includes('__pycache__') && !src.endsWith('.pyc'),
    })
    for (const path of await walk(to)) {
      const raw = await readFile(path)
      if (!TEXT.has(extname(path).toLowerCase())) {
        files.push({ target: path, sha256: createHash('sha256').update(raw).digest('hex') })
        continue
      }
      const next = transform(raw.toString('utf8'))
      await writeFile(path, next, 'utf8')
      files.push({ target: path, sha256: await sha256(next) })
    }
  }

  for (const rel of SCRIPTS) {
    files.push(await copyFile(join(specifyScripts, rel), join(packageRoot, 'scripts', rel), {
      patch: rel.endsWith('create-new-feature.ps1') ? 'create-feature' : undefined,
    }))
  }
  for (const rel of TEMPLATES) {
    files.push(await copyFile(join(templates, rel), join(packageRoot, 'templates', rel)))
  }
  for (const rel of DOCS) {
    files.push(await copyFile(join(docs, rel), join(packageRoot, 'docs', rel)))
  }

  // 不 spawn 子进程读版本：受限环境里 pipe 型子进程会 EPERM，直接读 .git。
  let revision = 'unknown'
  try {
    const head = (await readFile(join(source, '.git', 'HEAD'), 'utf8')).trim()
    revision = head.startsWith('ref: ')
      ? (await readFile(join(source, '.git', head.slice(5).trim()), 'utf8')).trim()
      : head
  } catch {
    // 非 git 来源只记录 unknown，不阻断生成。
  }

  const manifest = {
    generatedBy: 'build/sync-from-cordev.mjs',
    source,
    sourceRevision: revision,
    skills: SKILLS.map(renameSkill),
    files: files.map((row) => ({ path: relative(packageRoot, row.target).replaceAll('\\', '/'), sha256: row.sha256 })),
  }
  await writeFile(join(packageRoot, 'sync-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  console.log(`synced ${files.length} files from ${source} @ ${revision}`)
}

await main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
