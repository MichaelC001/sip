/**
 * [INPUT]: commandCatalog 提供常用操作、完整命令与订阅来源。CommandModal 提供输入和键盘选择。
 * [OUTPUT]: createCommandList 先匹配完整目录。CommandList 只挂载可见行。CommandFooter 说明回车的实际动作。
 * [POS]: 统一键盘与鼠标的命令顺序。未输入命令关键词时不索引书架和订阅。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, effect, List, Text, View, type ListRef } from "nsh";
import { t } from "../utils/i18n";
import { buildCommandCatalog, buildLibraryCommands, type CommandAction, type WorkspaceCommands } from "./commandCatalog";
import { Ico } from "./Icons";
import { SipButton } from "./SipButton";

const QUICK = ["nav-inbox", "nav-recommend", "nav-bookshelf", "act-activity-center", "act-ai-memory", "act-manage-subscriptions"];
const ROW_HEIGHT = 40;

export function isCommandQuery(value: string) {
  return /^[>＞]/.test(value.trimStart());
}

export function createCommandList(workspace: () => WorkspaceCommands, query: () => string) {
  const actions = computed(() => buildCommandCatalog(workspace()));
  const quick = computed(() => {
    const byId = new Map(actions().map(item => [item.id, item]));
    return QUICK.map(id => byId.get(id)).filter((item): item is CommandAction => !!item);
  });
  const index = computed(() => [...actions(), ...buildLibraryCommands()].map(item => ({
    item,
    title: item.label.toLowerCase(),
    text: [item.label, item.group, item.keywords].join(" ").toLowerCase(),
  })));

  return computed(() => {
    const raw = query().trim();
    if (!raw) return quick();
    if (!isCommandQuery(raw)) return [];
    const q = raw.slice(1).trim().toLowerCase();
    if (!q) return actions();
    const terms = q.split(/\s+/);
    const exact: CommandAction[] = [];
    const prefix: CommandAction[] = [];
    const titleHits: CommandAction[] = [];
    const related: CommandAction[] = [];
    for (const { item, title, text } of index()) {
      if (title === q) exact.push(item);
      else if (title.startsWith(q)) prefix.push(item);
      else if (title.includes(q)) titleHits.push(item);
      else if (terms.every(term => text.includes(term))) related.push(item);
    }
    return [...exact, ...prefix, ...titleHits, ...related];
  });
}

export function commandPanelHeight(count: number) {
  return Math.min(536, Math.max(232, count * ROW_HEIGHT + 144));
}

export function CommandList(props: {
  items: () => CommandAction[];
  commandMode: () => boolean;
  selected: () => number;
  browse: () => void;
  run: (action: CommandAction) => void;
}) {
  let scroll: ListRef | null = null;
  let top = 0;
  let height = 0;

  // 每行定高。只移动刚越过视口的距离，不让整列跟着方向键跳动。
  effect(() => {
    const index = props.selected();
    const count = props.items().length;
    if (!scroll || !count) return;
    const y = Math.max(index, 0) * ROW_HEIGHT;
    const end = y + ROW_HEIGHT;
    if (y < top || (height && end > top + height)) {
      top = y < top ? y : end - height;
      scroll.scrollTo({ y: top, animated: false });
    }
  });

  return (
    <View class="flex-1 min-h-0 px-2.5 pb-2.5">
      <View class="flex-row items-center justify-between px-2.5" style={{ height: 40 }}>
        <View class="flex-row items-center gap-3 flex-1 min-w-0">
          <Text class="text-[12px] font-medium text-muted-foreground">
            {t(props.commandMode() ? "command.panel" : "command.frequent")}
          </Text>
          <If when={props.commandMode()}>
            <Text class="text-[12px] text-muted-foreground line-clamp-1 shrink">{t("command.findTarget")}</Text>
          </If>
        </View>
        <If when={!props.commandMode()} else={
          <Text class="text-[12px] text-muted-foreground">{props.items().length}</Text>
        }>
          <View testID="cmd-browse-commands" role="button" accessibilityLabel={t("command.browseAll")}
            class="flex-row items-center gap-2 px-2 rounded-md hover:bg-accent active:opacity-75"
            style={{ cursor: "pointer", height: 30 }} onPress={props.browse}>
            <Text class="text-[12px] font-medium text-sip-accent">{t("command.browseAll")}</Text>
            <Keycap label=">" />
          </View>
        </If>
      </View>
      <If when={props.items().length > 0} else={
        <View class="flex-1 items-center justify-center gap-2">
          <Text class="text-[14px] text-foreground">{t("command.noCommands")}</Text>
          <SipButton testID="cmd-reset-commands" variant="secondary" label={() => t("command.commandsReset")}
            size="sm" onPress={props.browse} />
        </View>
      }>
        <List
          ref={ref => { scroll = ref; }}
          class="flex-1"
          testID="command-list"
          each={props.items()}
          keyExtractor={item => item.id}
          estimatedItemSize={ROW_HEIGHT}
          onScroll={e => { top = Math.max(0, e.offset.y); }}
          onLayout={e => { height = e.bounds.size.height; }}
        >
          {(cmd, index) => {
            const active = () => index() === props.selected();
            return (
              <View testID={cmd().id} role="button" accessibilityLabel={cmd().label}
                accessibilityState={{ selected: active() }} onPress={() => props.run(cmd())}
                style={{ cursor: "pointer", height: ROW_HEIGHT }}
                class={`flex-row items-center justify-between gap-3 rounded-lg px-2.5 ${active() ? "bg-sip-dot/10" : "hover:bg-accent active:bg-muted"}`}>
                <Ico icon={cmd().icon} size={16} class={active() ? "text-sip-accent" : "text-muted-foreground"} />
                <Text class={`line-clamp-1 text-[14px] flex-1 ${active() ? "font-semibold text-sip-accent" : "text-foreground"}`}>
                  {cmd().label}
                </Text>
                <View class="flex-row items-center gap-2" style={{ maxWidth: "38%" }}>
                  <Text class="text-[12px] line-clamp-1 shrink text-muted-foreground">{cmd().group}</Text>
                  <If when={!!cmd().shortcut}>
                    <Keycap label={cmd().shortcut ?? ""} />
                  </If>
                </View>
              </View>
            );
          }}
        </List>
      </If>
    </View>
  );
}

function Keycap(props: { label: string }) {
  return (
    <View class="items-center justify-center rounded border border-border bg-background px-1.5"
      style={{ minWidth: 21, height: 20, flexShrink: 0 }}>
      <Text class="text-[11.5px] font-medium text-muted-foreground">{props.label}</Text>
    </View>
  );
}

export function CommandFooter(props: { action: () => string; navigable: () => boolean }) {
  return (
    <View class="flex-row items-center gap-4 px-4 border-t border-border bg-muted/60" style={{ height: 38 }}>
      <If when={props.navigable()}>
        <View class="flex-row items-center gap-1">
          <Keycap label="↑" /><Keycap label="↓" />
          <Text class="text-[12px] text-muted-foreground pl-0.5">{t("command.moveSelection")}</Text>
        </View>
      </If>
      <If when={!!props.action()}>
        <View class="flex-row items-center gap-1.5">
          <Keycap label="↵" />
          <Text testID="cmd-return-action" class="text-[12px] text-foreground">{props.action()}</Text>
        </View>
      </If>
      <View class="flex-1" />
      <View class="flex-row items-center gap-1.5">
        <Keycap label="Esc" />
        <Text class="text-[12px] text-muted-foreground">{t("command.exitPanel")}</Text>
      </View>
    </View>
  );
}
