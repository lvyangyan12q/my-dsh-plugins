/**
 * Speckit 资源根：把包自身位置暴露给模型与 shell。
 *
 * 技能正文里的 {{SPECKIT_ROOT}} 在会话中换成这里的绝对路径；
 * `process.env.SPECKIT_ROOT` 让 pwsh 子进程能直接引用同一目录。
 * @module dsh-speckit
 */
import { fileURLToPath } from 'node:url'

export const name = 'speckit-root'

export const inject = ['systemPrompt']

/** 包根目录（src/ 的上一级）。 */
const packageRoot = fileURLToPath(new URL('../', import.meta.url))

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function apply(ctx) {
  process.env.SPECKIT_ROOT = packageRoot

  ctx.systemPrompt.section({
    name: 'speckit-root',
    order: 100,
    text: [
      '## Speckit 资源根目录',
      '',
      `SPECKIT_ROOT = ${packageRoot}`,
      '',
      '技能正文中的 {{SPECKIT_ROOT}} 用上面的绝对路径替换后读取；',
      '在 pwsh 命令中可以直接写 `$env:SPECKIT_ROOT`（本会话已设置同名环境变量），两者指向同一目录。',
    ].join('\n'),
  })
}
