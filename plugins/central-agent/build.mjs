/**
 * 中枢客户端面板构建脚本（票 26）。
 *
 * Host 侧仍是无构建 ESM；本脚本把 Web 客户端源码打成 DSH 客户端模块加载器要求的
 * CJS factory 形态（`window.__ModuleLoader__.load({ id, factory })`），产物
 * `lib/client.js` 预构建后随仓库提交供 DSH Git 加载（见 docs/plugin-development.md）。
 *
 * 修改 src/client*.js 后重新运行 `node build.mjs` 并提交 lib/client.js。
 * React 与宿主包按客户端模块表中的外部依赖处理，不重复打包。
 */
import { build } from 'esbuild'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))

await build({
  entryPoints: [join(root, 'src', 'client.js')],
  outfile: join(root, 'lib', 'client.js'),
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  sourcemap: false,
  external: ['react', 'react-dom', 'react/jsx-runtime', '@deepseek-ai/*'],
  banner: {
    js: 'window.__ModuleLoader__.load({id:"dsh-central-agent",factory:(require)=>{var module={exports:{}};var exports=module.exports;',
  },
  footer: { js: 'return module.exports;}});' },
})
