/**
 * [INPUT]: depends on expect, test from "nsh/test" and offerKeyForUpdate, shouldShowCliUpdateToast from ../src/store/agentUpdates
 * [OUTPUT]: verifies Orca-style daily cooldown and per-release dismissal memory for the floating CLI update toast
 * [POS]: Automated regression suite for local CLI Agent update toast visibility logic
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import { offerKeyForUpdate, shouldShowCliUpdateToast } from "../src/store/agentUpdates";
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

test("offerKeyForUpdate combines kind and latestVersion", () => {
  expect(offerKeyForUpdate({ kind: "codex", latestVersion: "0.130.0" })).toBe("codex@0.130.0");
});

test("shouldShowCliUpdateToast hides when empty or message-only", () => {
  expect(shouldShowCliUpdateToast([], { closedAt: 0, seen: [] }, 1000)).toBe(false);
  expect(
    shouldShowCliUpdateToast(
      [makeUpdate({ runnable: false, message: "no write permission" })],
      { closedAt: 0, seen: [] },
      1000
    )
  ).toBe(false);
});

test("shouldShowCliUpdateToast respects 24h cooldown for seen releases", () => {
  const now = 10_000_000;
  const u = makeUpdate();
  const seen = [offerKeyForUpdate(u)];
  // Dismissed 1 hour ago -> stay hidden
  expect(shouldShowCliUpdateToast([u], { closedAt: now - 3_600_000, seen }, now)).toBe(false);
  // Dismissed 25 hours ago -> re-remind
  expect(shouldShowCliUpdateToast([u], { closedAt: now - 25 * 3_600_000, seen }, now)).toBe(true);
});

test("shouldShowCliUpdateToast reappears immediately when a newer release arrives", () => {
  const now = 10_000_000;
  const oldSeen = [offerKeyForUpdate(makeUpdate({ latestVersion: "1.1.0" }))];
  const newer = makeUpdate({ latestVersion: "1.2.0" });
  // Even 10 seconds after dismissing 1.1.0, 1.2.0 shows right away
  expect(shouldShowCliUpdateToast([newer], { closedAt: now - 10_000, seen: oldSeen }, now)).toBe(true);
});
