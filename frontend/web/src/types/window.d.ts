interface Window {
  /** 默认的语言设置 */
  __LANG: string
  /** 部署时 config.js 注入的特性开关，覆盖默认值 */
  __FEATURES?: Record<string, boolean>
}
