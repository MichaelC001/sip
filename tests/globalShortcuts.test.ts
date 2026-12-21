/**
 * [INPUT]: depends on expect, test from "nsh/test", KeyEvent from "nsh", SipSettings from "../src/types", and helpers from "../src/utils/globalShortcuts"
 * [OUTPUT]: verifies shortcut normalization, platform formatting, KeyEvent capture (including macOS Option-key reverse mapping, Esc cancel, Backspace clear, bare-key & reserved combo rejection), legacy migration, conflict detection, and atomic swap patches
 * [POS]: Unit test suite for Sip system-wide global shortcuts engine
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import type { KeyEvent } from "nsh";
import type { SipSettings } from "../src/types";
import {
  areGlobalShortcutsAtDefault,
  buildGlobalShortcutsPatch,
  findGlobalShortcutConflict,
  formatGlobalShortcutLabel,
  formatGlobalShortcutParts,
  GLOBAL_SHORTCUT_DEFS,
  keyEventToShortcut,
  normalizeShortcut,
  resolveGlobalShortcuts,
  resolveReadingFocusShortcut,
} from "../src/utils/globalShortcuts";

function makeKeyEvent(
  partial: Omit<Partial<KeyEvent>, "modifiers"> & {
    key: string;
    modifiers?: Partial<KeyEvent["modifiers"]>;
  }
): KeyEvent {
  return {
    key: partial.key,
    code: partial.code ?? "",
    modifiers: {
      control: partial.modifiers?.control ?? false,
      alt: partial.modifiers?.alt ?? false,
      shift: partial.modifiers?.shift ?? false,
      platform: partial.modifiers?.platform ?? false,
      altGraph: partial.modifiers?.altGraph ?? false,
    },
    repeat: false,
    defaultPrevented: false,
    timestamp: 0,
    cancelled: false,
    isComposing: false,
  };
}

test("normalizeShortcut orders modifiers canonically and resolves aliases", () => {
  expect(normalizeShortcut("Option+Cmd+O")).toBe("alt+mod+o");
  expect(normalizeShortcut("shift+alt+ctrl+command+k")).toBe("ctrl+alt+shift+mod+k");
  expect(normalizeShortcut("cmdorctrl+option+=")).toBe("alt+mod+plus");
  expect(normalizeShortcut("")).toBe("");
  expect(normalizeShortcut("cmd+alt")).toBe("");
});

test("formatGlobalShortcutParts and Label adapt to macOS vs non-macOS", () => {
  // Apple HIG modifier order on macOS: ⌃ ⌥ ⇧ ⌘
  expect(formatGlobalShortcutParts("mod+alt+o", true)).toEqual(["⌥", "⌘", "O"]);
  expect(formatGlobalShortcutLabel("mod+alt+o", true)).toBe("⌥⌘O");
  expect(formatGlobalShortcutLabel("mod+,", false)).toBe("Ctrl+,");
  expect(formatGlobalShortcutLabel("mod+shift+a", false)).toBe("Ctrl+Shift+A");
  expect(formatGlobalShortcutLabel("mod+k", false)).toBe("Ctrl+K");
  // Standard Ctrl+Alt+Shift order on Windows / Linux
  expect(formatGlobalShortcutParts("mod+alt+o", false)).toEqual(["Ctrl", "Alt", "O"]);
  expect(formatGlobalShortcutLabel("mod+alt+o", false)).toBe("Ctrl+Alt+O");
  expect(formatGlobalShortcutParts("alt+shift+space", true)).toEqual(["⌥", "⇧", "Space"]);
});

test("keyEventToShortcut captures physical codes and macOS Option-key characters", () => {
  // Using physical code
  expect(
    keyEventToShortcut(
      makeKeyEvent({ key: "ø", code: "KeyO", modifiers: { platform: true, alt: true } }),
      true
    )
  ).toEqual({ kind: "shortcut", shortcut: "alt+mod+o" });

  // Empty code (GPUI macOS fallback) with Option-modified characters
  expect(
    keyEventToShortcut(
      makeKeyEvent({ key: "ø", code: "", modifiers: { platform: true, alt: true } }),
      true
    )
  ).toEqual({ kind: "shortcut", shortcut: "alt+mod+o" });

  expect(
    keyEventToShortcut(
      makeKeyEvent({ key: "Í", code: "", modifiers: { alt: true, shift: true } }),
      true
    )
  ).toEqual({ kind: "shortcut", shortcut: "alt+shift+s" });

  expect(
    keyEventToShortcut(
      makeKeyEvent({ key: "ß", code: "", modifiers: { alt: true } }),
      true
    )
  ).toEqual({ kind: "shortcut", shortcut: "alt+s" });

  // Function key allowed without modifier
  expect(keyEventToShortcut(makeKeyEvent({ key: "F8", code: "F8" }), true)).toEqual({
    kind: "shortcut",
    shortcut: "f8",
  });
});

test("keyEventToShortcut handles cancel, clear, bare modifiers, and reserved combos", () => {
  expect(keyEventToShortcut(makeKeyEvent({ key: "Escape", code: "Escape" }), true)).toEqual({
    kind: "cancel",
  });
  expect(keyEventToShortcut(makeKeyEvent({ key: "Backspace", code: "Backspace" }), true)).toEqual({
    kind: "clear",
  });
  expect(keyEventToShortcut(makeKeyEvent({ key: "Shift", code: "ShiftLeft" }), true)).toEqual({
    kind: "ignore",
  });

  const bare = keyEventToShortcut(makeKeyEvent({ key: "o", code: "KeyO" }), true);
  expect(bare.kind).toBe("invalid");

  const reservedMac = keyEventToShortcut(
    makeKeyEvent({ key: "q", code: "KeyQ", modifiers: { platform: true } }),
    true
  );
  expect(reservedMac.kind).toBe("invalid");

  const reservedWin = keyEventToShortcut(
    makeKeyEvent({ key: "F4", code: "F4", modifiers: { alt: true } }),
    false
  );
  expect(reservedWin.kind).toBe("invalid");
});

test("resolveGlobalShortcuts defaults only clipClipboard to alt+mod+o and leaves others unset", () => {
  expect(GLOBAL_SHORTCUT_DEFS.length).toBe(5);

  const def = resolveGlobalShortcuts({});
  expect(def.masterEnabled).toBe(true);
  expect(def.bindings.clipClipboard).toEqual({ shortcut: "alt+mod+o", enabled: true });
  expect(def.bindings.openClipboard).toEqual({ shortcut: "", enabled: true });
  expect(def.bindings.toggleWindow).toEqual({ shortcut: "", enabled: true });
  expect(def.bindings.openCommand).toEqual({ shortcut: "", enabled: true });
  expect(def.bindings.togglePlayback).toEqual({ shortcut: "", enabled: true });
  expect(areGlobalShortcutsAtDefault({})).toBe(true);

  // Legacy default "alt+shift+s" upgrades cleanly to "alt+mod+o"
  const migratedDefault = resolveGlobalShortcuts({
    globalClipEnabled: true,
    globalClipShortcut: "alt+shift+s",
  });
  expect(migratedDefault.bindings.clipClipboard.shortcut).toBe("alt+mod+o");

  // Custom legacy shortcut and disabled flag are preserved
  const migratedCustom = resolveGlobalShortcuts({
    globalClipEnabled: false,
    globalClipShortcut: "mod+shift+d",
  });
  expect(migratedCustom.bindings.clipClipboard).toEqual({
    shortcut: "shift+mod+d",
    enabled: false,
  });
});

test("findGlobalShortcutConflict and buildGlobalShortcutsPatch support atomic swap", () => {
  const base = {
    globalShortcuts: {
      openClipboard: { shortcut: "alt+mod+r", enabled: true },
    },
  } as SipSettings;
  const resolved = resolveGlobalShortcuts(base);

  const conflict = findGlobalShortcutConflict("clipClipboard", "mod+alt+r", resolved);
  expect(conflict?.id).toBe("openClipboard");

  const none = findGlobalShortcutConflict("clipClipboard", "mod+alt+o", resolved);
  expect(none).toBeNull();

  const swapPatch = buildGlobalShortcutsPatch(base, {
    binding: {
      clipClipboard: { shortcut: "mod+alt+r", enabled: true },
      openClipboard: { shortcut: "mod+alt+o" },
    },
  });
  expect(swapPatch.globalShortcuts?.clipClipboard?.shortcut).toBe("alt+mod+r");
  expect(swapPatch.globalShortcuts?.openClipboard?.shortcut).toBe("alt+mod+o");
  expect(swapPatch.globalClipShortcut).toBe("alt+mod+r");
  expect(swapPatch.globalClipEnabled).toBe(true);
});

test("resolveReadingFocusShortcut defaults to alt+f, normalizes custom values, and allows clearing", () => {
  expect(resolveReadingFocusShortcut({})).toBe("alt+f");
  expect(resolveReadingFocusShortcut({ readingFocusShortcut: null })).toBe("alt+f");
  expect(resolveReadingFocusShortcut({ readingFocusShortcut: "shift+alt+f" })).toBe("alt+shift+f");
  expect(resolveReadingFocusShortcut({ readingFocusShortcut: "" })).toBe("");
});
