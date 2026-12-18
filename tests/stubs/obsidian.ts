/**
 * Minimal runtime stub for the `obsidian` types-only package, used only by
 * tests that import plugin modules in Node. It is NOT loaded inside Obsidian.
 */
/* eslint-disable @typescript-eslint/no-empty-function, @typescript-eslint/no-unused-vars, @typescript-eslint/no-explicit-any */
export class App {}
export class Editor {}
export class MarkdownView {}
export class Modal { constructor(..._args: any[]) {} }
export class Notice { constructor(..._args: any[]) {} }
export class Setting { constructor(..._args: any[]) {} }
export class PluginSettingTab { constructor(..._args: any[]) {} }
export class ItemView { constructor(..._args: any[]) {} }
export class WorkspaceLeaf {}
export class Plugin {
  constructor(..._args: any[]) {}
  async loadData(): Promise<undefined> { return undefined }
  async saveData(_data: unknown): Promise<void> {}
}
export function addIcon(..._args: any[]): void {}
export function setIcon(..._args: any[]): void {}
export function getLanguage(): string { return 'zh-CN' }
