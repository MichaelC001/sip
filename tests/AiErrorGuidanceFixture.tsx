/**
 * [INPUT]: depends on mount, signal, Text, View from "nsh", Window from "nsh/desktop", VideoGenErrorCard from ../src/components/VideoGenPopover, ImageGenErrorCard from ../src/components/AiImageArtifactCard
 * [OUTPUT]: Minimal headless test fixture exercising VideoGenErrorCard and ImageGenErrorCard primary/secondary CTA hierarchy for expired vs transient errors
 * [POS]: Companion fixture for tests/AiErrorGuidance.test.tsx
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { VideoGenErrorCard } from "../src/components/VideoGenPopover";
import { ImageGenErrorCard } from "../src/components/AiImageArtifactCard";

function AiErrorGuidanceFixture() {
  const mode = signal<"expired" | "transient">("expired");
  const videoNav = signal("");
  const imageNav = signal("");
  const videoRetried = signal(0);
  const imageRetried = signal(0);

  const msg = () =>
    mode() === "expired"
      ? "模型调用失败：ChatGPT 登录已过期（invalid_grant），请前往设置重新登录"
      : "请求超时，请稍后重试";

  return (
    <View class="p-6 gap-4 bg-background">
      <View
        testID="toggle-mode"
        role="button"
        onPress={() => mode.set(mode() === "expired" ? "transient" : "expired")}
      >
        <Text>mode:{mode()}</Text>
      </View>

      <VideoGenErrorCard
        message={msg}
        onRetry={() => videoRetried.update((n) => n + 1)}
        onDismiss={() => {}}
        onOpenSettings={(pid, subTab) =>
          videoNav.set(`settings:${pid ?? ""}:${subTab ?? ""}`)
        }
      />
      <Text>{videoNav()}</Text>
      <Text>video-retried:{videoRetried()}</Text>

      <ImageGenErrorCard
        message={msg}
        onRetry={() => imageRetried.update((n) => n + 1)}
        onDismiss={() => {}}
        onOpenSettings={(pid, subTab) =>
          imageNav.set(`image-settings:${pid ?? ""}:${subTab ?? ""}`)
        }
      />
      <Text>{imageNav()}</Text>
      <Text>image-retried:{imageRetried()}</Text>
    </View>
  );
}

mount(() => (
  <Window id="main" title="AiErrorGuidance" defaultSize={{ width: 900, height: 700 }}>
    <AiErrorGuidanceFixture />
  </Window>
));
