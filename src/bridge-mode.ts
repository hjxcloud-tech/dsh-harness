/**
 * 桥接模式类型与迁移（纯函数，无 obsidian 依赖，可在测试环境解析）。
 *
 * v3.3.10：原字段名 `bridgeToObsidian` 及旧标题「DSH 聊天框桥接到 Obsidian」与它的实际行为
 * （控制 Obsidian 选区 → DSH 聊天框）方向相反，故更名为 `selectionSendMode`。
 * 旧字段在加载时迁移，见 `normalizeBridgeInteractionSettings`。
 */

/** 选区发送（Obsidian → DSH）三选项：off 关闭 / auto 自动发送 / rightClick 右键发送。 */
export type SelectionSendMode = 'off' | 'auto' | 'rightClick'

/** @deprecated v3.3.10 起的旧名；保留导出仅供迁移前代码引用，新代码用 SelectionSendMode。 */
export type BridgeToObsidianMode = SelectionSendMode

export function isSelectionSendMode(v: unknown): v is SelectionSendMode {
  return v === 'off' || v === 'auto' || v === 'rightClick'
}

/**
 * 旧版（≤1.9.4）data.json 里 bridgeToObsidian 是布尔值；升级后布尔会覆盖新默认
 * 'auto'，导致设置页下拉 setValue(boolean) 匹配不到任何选项而不显示默认值。
 * true → 'auto'（旧开关开，默认自动发送）；false → 'off'。
 * 已是合法三选项或未知值时返回 null（由调用方保持原值，不写盘）。
 */
export function migrateBridgeMode(v: unknown): SelectionSendMode | null {
  if (v === true) return 'auto'
  if (v === false) return 'off'
  return null
}

/** v3.3.10 的桥接交互设置迁移输入：包含旧字段 `bridgeToObsidian`。 */
export interface BridgeInteractionSettingsInput {
  selectionSendMode?: unknown
  openLinksInObsidian?: unknown
  bridgeToObsidian?: unknown
}

/**
 * v3.3.10：把旧的单字段 `bridgeToObsidian` 拆成两个正交设置。
 *
 * 旧语义里 `off` 同时关闭「选区发送」与「从 DSH 打开库内链接」；迁移时完整保留这两个后果：
 * - 旧布尔 true / 'auto' → 选区发送 auto，打开链接 true；
 * - 旧布尔 false / 'off' → 选区发送 off，打开链接 false；
 * - 旧 'rightClick' → 选区发送 rightClick，打开链接 true；
 * - 新字段已存在时优先用新字段（支持旧字段与新字段并存的过渡数据）。
 */
export function normalizeBridgeInteractionSettings(input: BridgeInteractionSettingsInput): {
  selectionSendMode: SelectionSendMode
  openLinksInObsidian: boolean
} {
  const legacy = input.bridgeToObsidian
  const legacyMode: SelectionSendMode | null =
    typeof legacy === 'boolean' ? (legacy ? 'auto' : 'off') : isSelectionSendMode(legacy) ? legacy : null
  const selectionSendMode: SelectionSendMode = isSelectionSendMode(input.selectionSendMode)
    ? input.selectionSendMode
    : (legacyMode ?? 'auto')
  const openLinksInObsidian =
    typeof input.openLinksInObsidian === 'boolean'
      ? input.openLinksInObsidian
      : legacyMode === null
        ? true
        : legacyMode !== 'off'
  return { selectionSendMode, openLinksInObsidian }
}

/** 加载时是否需要写回迁移后的桥接交互设置（不因全新安装的缺省对象而写盘）。 */
export function bridgeInteractionMigrationNeeded(input: BridgeInteractionSettingsInput): boolean {
  if ('bridgeToObsidian' in input) return true
  if (input.selectionSendMode !== undefined && !isSelectionSendMode(input.selectionSendMode)) return true
  if (input.openLinksInObsidian !== undefined && typeof input.openLinksInObsidian !== 'boolean') return true
  return false
}

/**
 * 填充写入方式（v2.8.0 / setDraft 设计 P1+P2）。
 *
 * - `auto`（默认）＝**优先官方模型层写入**：桥接以「裸包名条目 + node_modules 链接」（package 模式）
 *   安装，从而带得动客户端半 `client.js`；客户端半从官方输入插槽拿到 `inputActions.setDraft(text)`，
 *   由页面脚本调用它写入隐式行。`setDraft` 走 Lexical 模型层更新，**不需要输入框获得焦点**，
 *   因此框选后隐式行立即出现、且不会把用户正在敲的键吸进聊天框。
 *   v2.8.7：`setDraft` 是整体替换，故「框内已有用户文字」也允许走这条路（此前被一道门禁止，
 *   代价是有文字时只能等 DOM 分段写入、明显更慢）；放开的前提是三道保险——写前记下"行外用户文字"
 *   基线并**逐字复核**、复核分行是否真成立（结构判据）、任一项不过就**回滚成写前内容**再走 DOM 路径。
 *   焦点已在输入框内时仍走 DOM 定向（只换那一小段，用户文字不经我们手）。
 *   官方接口不可达（DSH 版本不含该插槽、客户端半未激活）时，页面脚本**退回**原有的 DOM 定向替换
 *   路径，行为与 `dom` 模式逐字一致；v3.3.6 起桥接链接对账失败会在安装层结构化失败，不再伪装成可用。
 * - `dom`＝强制只用 DOM 路径（v2.5.3 的定向替换：写入必须临时持有输入框焦点）。
 *   给用户一个「关掉实验特性」的开关，也用于排查 package 模式与 DSH 版本的兼容问题。
 */
export type BridgeInputMode = 'auto' | 'dom'

/** 把任意输入归一为合法 BridgeInputMode（未知/缺省 → auto）。 */
export function normalizeBridgeInputMode(v: unknown): BridgeInputMode {
  return v === 'dom' ? 'dom' : 'auto'
}

/**
 * 由输入方式推出桥接**补丁条目形态**（v2.7.0 / A3 起 `writeBridgeFiles` 支持两种）。
 * 只有 package 模式才能让装载器把 `client.js` 编进 /plugins combo（装载器显式排除路径形态条目），
 * 而客户端半正是 `setDraft` 的唯一来源——两件事是同一个开关的两面，故在此统一推导，
 * 避免调用方各自拼装。
 */
export function installModeFor(input: BridgeInputMode): 'package' | 'path' {
  return input === 'auto' ? 'package' : 'path'
}
