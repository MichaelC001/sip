/**
 * [INPUT]: depends on expect/test from "nsh/test", coverDimensions/platformLabel from src/components/AssistantResourceCards, and globalAudio state/handoff helpers from src/store/globalAudio
 * [OUTPUT]: verifies aspect-ratio-locked cover dimensions (square/video/book), platform labels, global episode handoff consume-once semantics, and clean reset behavior
 * [POS]: Regression tests for Learning Assistant rich resource cards and GlobalMiniPlayer handoff store
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import {
  coverDimensions,
  platformLabel,
} from "../src/components/AssistantResourceCards";
import {
  consumeEpisodeHandoff,
  globalAudioBuffering,
  globalAudioDuration,
  globalAudioPlaying,
  globalAudioTime,
  globalEpisode,
  isGlobalEpisodeActive,
  setEpisodeHandoffForTest,
  stopGlobalEpisode,
} from "../src/store/globalAudio";

test("coverDimensions locks aspect ratios to prevent layout jitter", () => {
  expect(coverDimensions("square")).toEqual({ width: 48, height: 48, radius: 8 });
  expect(coverDimensions("video")).toEqual({ width: 84, height: 48, radius: 8 });
  expect(coverDimensions("book")).toEqual({ width: 36, height: 50, radius: 6 });
});

test("platformLabel maps supported podcast and video platforms cleanly", () => {
  expect(platformLabel("xiaoyuzhou")).toBe("小宇宙");
  expect(platformLabel("youtube")).toBe("YouTube");
  expect(platformLabel("bilibili")).toBe("B站");
  expect(platformLabel("ted")).toBe("TED");
  expect(platformLabel("apple")).toBe("Apple Podcasts");
  expect(platformLabel("spotify")).toBe("Spotify");
});

test("consumeEpisodeHandoff consumes matching episode once and preserves mismatches", () => {
  setEpisodeHandoffForTest({ episodeId: "ep-xyz-27", seconds: 142.5, autoPlay: true });
  expect(consumeEpisodeHandoff("other-ep")).toBeNull();
  expect(consumeEpisodeHandoff("ep-xyz-27")).toEqual({
    episodeId: "ep-xyz-27",
    seconds: 142.5,
    autoPlay: true,
  });
  expect(consumeEpisodeHandoff("ep-xyz-27")).toBeNull();
});

test("stopGlobalEpisode resets all global playback signals cleanly", () => {
  globalEpisode.set({
    id: "ep-1",
    showId: "show-1",
    title: "Test Episode",
    showTitle: "Test Show",
    audioUrl: "https://example.invalid/a.mp3",
    durationSec: 600,
  });
  globalAudioPlaying.set(true);
  globalAudioBuffering.set(true);
  globalAudioTime.set(123);
  globalAudioDuration.set(600);
  expect(isGlobalEpisodeActive()).toBe(true);

  stopGlobalEpisode({ silent: true });
  expect(isGlobalEpisodeActive()).toBe(false);
  expect(globalEpisode()).toBeNull();
  expect(globalAudioPlaying()).toBe(false);
  expect(globalAudioBuffering()).toBe(false);
  expect(globalAudioTime()).toBe(0);
  expect(globalAudioDuration()).toBe(0);
});
