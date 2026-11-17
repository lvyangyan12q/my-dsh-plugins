/**
 * 中枢客户端面板构建脚本（票 26，可选步骤）。
 *
 * Host 侧仍是无构建 ESM；本脚本只把 Web 客户端源码打成 DSH 客户端模块加载器要求的
 * CJS factory 形态（`window.__ModuleLoader__.load({ id, factory })`）。
 *
 * 前置：本仓库当前的环境没有 node_modules，**本票未执行也未提交构建产物**；
 * 安装到 profile 前需要在具备 `esbuild` 的环境运行 `node build.mjs`，并确认
 * `lib/client.js` 能加载。React 与宿主包按客户端模块表中的外部依赖处理，不重复打包。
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
