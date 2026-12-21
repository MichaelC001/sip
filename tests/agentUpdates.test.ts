/**
 * [INPUT]: 用模拟版本信息与执行器测试手动检查。
 * [OUTPUT]: 断言无后台检查、显式更新、并发保护与失败重试。
 * [POS]: 本机工具状态回归，不访问真实工具及网络。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import { sipApi } from "../src/api/client";
import { checkAgentCliUpdates, cliCheckNote, cliUpdateRuns, cliUpdatesMap, runAgentCliUpdate } from "../src/store/agentUpdates";
import type { AgentCliUpdateInfo } from "../src/types";

function makeUpdate(overrides: Partial<AgentCliUpdateInfo> = {}): AgentCliUpdateInfo {
  return {
    id: "cli-claude",
    kind: "claude",
    name: "Claude Code",
    installedVersion: "1.0.0",
    latestVersion: "1.1.0",
    runnable: true,
    command: "claude update",
    binaryPath: "/Users/me/.local/bin/claude",
    realPath: "/Users/me/.local/bin/claude",
    ...overrides,
  };
}

test("检查与执行分离，手动选择后才更新且不能重复点击", async () => {
  let checks = 0, runs = 0;
  const check = sipApi.checkAgentUpdates, run = sipApi.runAgentUpdate;
  const before = cliUpdatesMap(), history = cliUpdateRuns();
  try {
    sipApi.checkAgentUpdates = async (force) => {
      expect(force).toBe(true);
      checks++;
      return { updates: [makeUpdate(), makeUpdate({ kind: "custom", runnable: false })], checkedAt: 1 };
    };
    sipApi.runAgentUpdate = async (kind) => {
      runs++;
      return { kind, ok: runs > 1, command: "模拟", output: "记录", installedVersion: "1.1.0" };
    };
    expect(checks).toBe(0);
    expect(await runAgentCliUpdate("claude")).toBe(false);
    await Promise.all([checkAgentCliUpdates(), checkAgentCliUpdates()]);
    expect(checks).toBe(1);
    expect(await runAgentCliUpdate("custom")).toBe(false);
    expect(runs).toBe(0);
    await Promise.all([runAgentCliUpdate("claude"), runAgentCliUpdate("claude")]);
    expect(runs).toBe(1);
    expect(cliUpdateRuns().claude.phase).toBe("failed");
    expect(await runAgentCliUpdate("claude")).toBe(true);
    expect(cliUpdateRuns().claude.phase).toBe("done");
    expect(cliUpdatesMap().claude).toBe(undefined);
    expect(await runAgentCliUpdate("claude")).toBe(false);
    expect(runs).toBe(2);
    sipApi.checkAgentUpdates = async () => { throw new Error("已离线"); };
    await checkAgentCliUpdates();
    expect(cliCheckNote().includes("已离线")).toBe(true);
  } finally {
    sipApi.checkAgentUpdates = check;
    sipApi.runAgentUpdate = run;
    cliUpdatesMap.set(before);
    cliUpdateRuns.set(history);
    cliCheckNote.set("");
  }
});
