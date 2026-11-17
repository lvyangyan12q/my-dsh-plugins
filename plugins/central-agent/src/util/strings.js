/**
 * 共享的小型字符串判定工具。
 *
 * `nonEmptyString` 原在约 25 个模块里各复制一份；抽到此处后所有服务端模块
 * 共用同一实现（行为不变：只认「字符串且 trim 后非空」）。
 *
 * `src/client-view.js` 保持零 import（纯视图模型，测试明确断言不得有 import），
 * 因此它保留本地同名副本；这是刻意的例外，不是遗漏。
 */

/** @param {unknown} value @returns {boolean} */
export const nonEmptyString = (value) => typeof value === 'string' && value.trim() !== ''
