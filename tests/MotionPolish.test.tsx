/**
 * [INPUT]: depends on expect, open, test from "nsh/test", KubaiIcon resolveKubaiTones, SIP_THEMES, and motion helpers from ../src/utils/motion
 * [OUTPUT]: verifies reduceMotion-safe transition/press builders, KubaiIcon duotone contrast separation across all 5 themes, and interactive behavior of SipSwitch, SipSegmentedControl, SipCopyButton, SipChevron, SipCountingNumber, KubaiIcon, and SipWorkingDot via ./MotionPolish.tsx
 * [POS]: Automated regression suite for Animate-UI inspired native motion tokens, KubaiIcon choreography, and shared micro-interaction primitives
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import { resolveKubaiTones } from "../src/components/KubaiIcon";
import { SIP_THEMES } from "../src/utils/tokens";
import {
  SIP_EASE_SNAPPY,
  SIP_SPRING_PILL,
  sipButtonTransition,
  sipColorTransition,
  sipIconPressStyle,
  sipPressStyle,
  sipSpringTransition,
} from "../src/utils/motion";

test("motion helpers emit native spring/bezier styles and gracefully disable under reduceMotion or disabled", () => {
  const btn = sipButtonTransition(false);
  expect(btn.borderCurve).toBe("continuous");
  expect(btn.transitionProperty).toContain("transform");
  expect(btn.transitionTimingFunction).toBe(SIP_EASE_SNAPPY);

  const btnReduced = sipButtonTransition(true);
  expect(btnReduced.transitionProperty).toBe("none");
  expect(btnReduced.transitionDuration).toBe(0);

  const color = sipColorTransition(140, false);
  expect(color.transitionDuration).toBe(140);
  expect(color.transitionProperty).not.toContain("transform");

  const spring = sipSpringTransition("transform, width", SIP_SPRING_PILL, false);
  expect(spring.transitionTimingFunction).toBe(SIP_SPRING_PILL);
  expect(sipSpringTransition("transform", SIP_SPRING_PILL, true).transitionProperty).toBe("none");

  expect(sipPressStyle(true, 0.97, false)).toBeUndefined();
  expect(sipPressStyle(false, 0.97, true)).toEqual({ opacity: 0.78 });
  expect(sipPressStyle(false, 0.97, false)).toEqual({ opacity: 0.88, scale: 0.97 });
  expect(sipIconPressStyle(false, false)).toEqual({ opacity: 0.72 });
});

test("SipSwitch, SipSegmentedControl, SipCopyButton, SipChevron, and SipCountingNumber interact cleanly", async () => {
  using app = await open("./MotionPolish.tsx", { locale: "zh-CN" });

  await app.waitFor("text:switch:off");
  await app.press("id:motion-switch");
  await app.waitFor("text:switch:on");
  await app.press("id:motion-switch-lock");
  expect(app.enabled("id:motion-switch")).toBe(false);
  expect(app.shows("text:switch:on")).toBe(true);

  await app.waitFor("text:seg:a");
  await app.press("id:seg-b");
  await app.waitFor("text:seg:b");

  await app.waitFor("text:复制");
  await app.press("id:motion-copy");
  await app.waitFor("text:已复制");
  await app.waitFor("text:copies:1");

  await app.waitFor("text:chevron:closed");
  await app.press("id:motion-chevron-btn");
  await app.waitFor("text:chevron:open");

  await app.waitFor("text:42 篇");
  await app.press("id:motion-count-inc");
  await app.waitFor("text:108 篇");

  await app.waitFor("text:kubai:idle");
  await app.press("id:motion-kubai-hover");
  await app.waitFor("text:kubai:hovered");
  await app.press("id:motion-kubai-active");
  await app.waitFor("text:kubai:active");
  await app.press("id:motion-kubai-hover");
  await app.waitFor("text:kubai:idle");
});

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, "");
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function srgbLuma(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function rgbDist(a: string, b: string): number {
  const [r1, g1, b1] = hexToRgb(a);
  const [r2, g2, b2] = hexToRgb(b);
  return Math.hypot(r1 - r2, g1 - g2, b1 - b2);
}

test("resolveKubaiTones preserves clear duotone separation across all 5 themes in light and dark modes", () => {
  for (const theme of SIP_THEMES) {
    for (const scheme of ["light", "dark"] as const) {
      const isDark = scheme === "dark";
      const tones = resolveKubaiTones(theme[scheme], isDark);
      expect(rgbDist(tones.idlePrimary, tones.idleSecondary)).toBeGreaterThan(45);
      expect(rgbDist(tones.hoverPrimary, tones.hoverSecondary)).toBeGreaterThan(60);
      expect(rgbDist(tones.activePrimary, tones.activeSecondary)).toBeGreaterThan(65);
    }
  }

  const pureInkLight = resolveKubaiTones(
    SIP_THEMES.find((t) => t.id === "pure-ink")!.light,
    false
  );
  // Secondary layer stays light silver on hover instead of collapsing into dark charcoal.
  expect(srgbLuma(pureInkLight.hoverSecondary)).toBeGreaterThan(0.65);
  expect(srgbLuma(pureInkLight.hoverPrimary)).toBeLessThan(0.35);
});
