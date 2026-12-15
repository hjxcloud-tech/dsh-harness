/**
 * 带内置中文兜底的 `t()`（v3.2.0，Node 运行时下载与重装目标改造用）。
 *
 * 为什么需要：本功能的文案键需要与 UI 集成同批加入 `src/i18n.ts`；在键尚未收录时
 * `t()` 会原样返回键名（见 i18n.ts 契约），界面会直接显示 `install.node.xxx` 这种裸 key。
 * 这里在键未收录时回退到内置中文（并自己替换 `{var}`），键收录后自动改走 `t()` 的中英双语。
 * 键一经收录即与普通 `t()` 完全一致，调用方无需改动；建议的键与中英文案见交付报告。
 */
import { t } from './i18n'

/** 取当前语言文案；键尚未收录时用内置中文兜底并替换占位符。 */
export function tr(key: string, fallback: string, vars?: Record<string, string | number>): string {
  const text = t(key, vars)
  if (text !== key) return text
  if (!vars) return fallback
  return fallback.replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name] ?? ''))
}
