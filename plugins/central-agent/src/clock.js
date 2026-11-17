/** 可注入时钟：所有持久时间戳都走 clock.now()（ISO 8601 字符串），测试用 fake clock 控制。 */
export const systemClock = {
  now: () => new Date().toISOString(),
}
