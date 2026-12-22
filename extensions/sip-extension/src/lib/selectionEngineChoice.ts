/**
 * [INPUT]: 选区卡引擎操作、网页设置与后台保存回执。
 * [OUTPUT]: 区分本次引擎和后续划词默认。恢复跟随网页时更新当前查询。
 * [POS]: 只接收请求偏好。结果来源由选区卡从原生响应读取。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { ExtSettings, TranslateEngine } from "./types.ts";

type EngineSettings = Pick<ExtSettings, "translateEngine" | "selectionTranslateEngine">;

export const SELECTION_ENGINE_LABELS: Record<TranslateEngine, string> = {
  auto: "智能",
  ai: "AI",
  google: "谷歌",
  microsoft: "微软",
  bilibili: "B 站",
};

export class SelectionEngineChoice {
  current: TranslateEngine = "auto";
  saving = false;
  message = "";
  private card = 0;
  private choice = 0;
  private readonly readSettings: () => EngineSettings;
  private readonly persist: (engine: TranslateEngine | null) => Promise<void>;

  constructor(
    readSettings: () => EngineSettings,
    persist: (engine: TranslateEngine | null) => Promise<void>,
  ) {
    this.readSettings = readSettings;
    this.persist = persist;
  }

  get defaultEngine(): TranslateEngine | null {
    return this.readSettings().selectionTranslateEngine;
  }

  begin(): void {
    const settings = this.readSettings();
    this.card += 1;
    this.current = settings.selectionTranslateEngine ?? settings.translateEngine;
    this.message = "";
  }

  select(engine: TranslateEngine): boolean {
    if (this.current === engine) return false;
    this.choice += 1;
    this.current = engine;
    return true;
  }

  async setDefault(engine: TranslateEngine | null): Promise<boolean> {
    if (this.saving || this.defaultEngine === engine) return false;
    const card = this.card;
    const choice = this.choice;
    this.saving = true;
    this.message = "";
    try {
      await this.persist(engine);
      if (card !== this.card) return false;
      return engine === null && choice === this.choice && this.select(this.readSettings().translateEngine);
    } catch {
      if (card === this.card) this.message = "保存失败，请重试";
      return false;
    } finally {
      this.saving = false;
    }
  }
}
