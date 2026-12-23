/**
 * [INPUT]: 学习助理独立窗口与四种语言。AssistantStudyChecks 提供可见性和定位断言。
 * [OUTPUT]: 核对原句和前后文独立展开。答错或未作答时隐藏新题。核对答对后带原句练习，重答不改期。核对长摘录可展开，提问材料完整。核对出处不换题或改期。作答追问只展示引文和简短问题。验证中断后恢复原段和作答。普通问题仅回填。验证短答独立传递并完整显示原句。列表等待期间也能直达指定段落。验证主动导读、原句跳转和聊天搜索。验证四语推荐理由及其检索。验证原句偏好和失败重试。验证窄窗完整原句、追问时保留草稿、译文提示和同题重练。保留原生截图。
 * [POS]: 真实卡片和状态仓库共同执行。阅读数据全部由夹具提供。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";

import { fits, settled, shot, visible } from "./AssistantStudyChecks";

test("zh-CN 学习中断后带着原段重试，保留读到的半段和输入框草稿", async () => {
  const width = 440;
  using app = await open("./AssistantStudy.tsx", { platform: "windows", locale: "zh-CN", width, height: 820,
    storage: { "assistant.scenario": "daily", "assistant.interrupt": "stop" }, reducedMotion: true });
  await app.setViewport(width, 820);
  await app.waitFor("id:assistant-next-step-discuss");
  await app.type("text:这周我读到了哪些相反的观点？", "我还想问的问题");
  await app.press("id:assistant-next-step-discuss");
  const partial = "先看答卷人数，再判断这个比例的含义。";
  await app.waitUntil(() => app.texts().join("").includes(partial));
  await app.press("id:ai-composer-stop");
  await app.waitFor("text:已停止回答");
  await app.waitFor("text:重新回答");
  expect(app.texts().join("")).toContain(partial);
  expect(app.texts().join("")).not.toContain('"reply"');
  expect(app.texts().join("")).not.toContain("旧请求的取消回执");
  await app.waitUntil(() => Boolean(visible(app, "assistant-study-open-a1")));
  fits(app, "study-open-a1", width);
  await shot(app, "study-interrupted");
  await app.press("id:assistant-study-open-a1");
  await app.waitFor("id:article-document");
  await app.waitFor("id:reader-return-btn");
  await app.press("id:reader-return-btn");
  await app.waitFor("text:重新回答");
  expect(app.texts().join("")).toContain(partial);
  await app.press("text:重新回答");
  await app.waitFor("text:Study fixture");
  const first = JSON.parse(app.storage()["assistant.request.0"]!);
  const next = JSON.parse(app.storage()["assistant.request.1"]!);
  expect(first.studyTurnId).toBeTruthy();
  expect(next.studyTurnId).toBe(first.studyTurnId);
  expect(next.streamKey === first.streamKey).toBe(false);
  expect(next.study.quote).toContain("学生占 62%");
  expect(next.study).toEqual(first.study);
  expect(next.question).toBe(first.question);
  expect(app.texts().join("")).not.toContain(partial);
  expect(app.shows("text:重新回答")).toBe(false);
  // 今日建议保留一份问题，对话中只有一条同名提问。
  expect(app.texts().filter(s => s.includes(first.question)).length).toBe(2);
  expect(app.texts().filter(s => s.includes("“" + first.study.quote + "”")).length).toBe(1);
  await app.press("id:ai-composer-send");
  await app.waitUntil(() => app.storage()["assistant.question"] === "我还想问的问题");
});

test("学习中断后重试带原答案，核对和复习时间不重复写入", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 530, height: 820,
    storage: { "assistant.scenario": "review", "assistant.interrupt": "failed" }, reducedMotion: true });
  await app.setViewport(530, 820);
  await app.waitFor("id:assistant-next-step-write");
  await app.type("id:assistant-next-step-write", "主动复述");
  await app.press("id:assistant-next-step-reveal");
  await app.press("id:assistant-next-step-discuss");
  await app.waitFor("text:暂时没收到回答");
  expect(app.shows("text:上游响应超时")).toBe(false);
  await app.press("text:查看原因");
  await app.waitFor("text:上游响应超时");
  await app.press("text:收起原因");
  await app.waitFor("id:assistant-study-open-h-demo");
  expect(app.shows("id:ai-user-source-quote")).toBe(true);
  expect(app.storage()["assistant.question"]).toBe("我的回答「主动复述」\n我理解得准确吗？");
  await shot(app, "practice-interrupted");
  await app.press("text:重新回答");
  await app.waitFor("text:Study fixture");
  const first = JSON.parse(app.storage()["assistant.request.0"]!);
  const next = JSON.parse(app.storage()["assistant.request.1"]!);
  expect(next.study.kind).toBe("practice");
  expect(next.study.material).toEqual(first.study.material);
  expect(next.study.material.quote).toContain("active recall");
  expect(next.study.material.cue).toContain("____");
  expect(next.study.material.attempt).toBe("主动复述");
  expect(next.study.material.translation).toContain("主动回忆");
  expect(next.question).not.toContain("active recall");
  expect(next.question).toContain("主动复述");
  expect(next.question).toBe(first.question);
  expect(next.studyTurnId).toBeTruthy();
  expect(next.studyTurnId).toBe(first.studyTurnId);
  expect(app.storage()["assistant.lastAction"]).toBeUndefined();
});

test("学习中断时普通问题先放回输入框，配置错误能打开设置", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 470, height: 800,
    storage: { "assistant.interrupt": "setup" }, reducedMotion: true });
  const question = "帮我找到上周读的一篇文章";
  await app.waitFor("id:learning-assistant-view");
  await app.type("text:这周我读到了哪些相反的观点？", question);
  await app.press("id:ai-composer-send");
  await app.waitFor("text:编辑问题");
  expect(app.shows("text:配置模型")).toBe(true);
  expect(app.shows("text:重新回答")).toBe(false);
  await app.press("text:编辑问题");
  await app.waitFor("text:复制问题");
  expect(app.storage()["assistant.questionCount"]).toBe("1");
  await app.press("id:ai-composer-send");
  await app.waitUntil(() => app.storage()["assistant.questionCount"] === "2");
  expect(app.storage()["assistant.question"]).toBe(question);
});

for (const kind of ["review-source", "practice-source"]) {
  test("复习看完出处仍能带着原作答追问，再由自己安排复习 " + kind, async () => {
    const manual = kind === "practice-source";
    using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 525, height: 860,
      storage: { "assistant.scenario": kind }, reducedMotion: true });
    await app.setViewport(525, 860);
    if (manual) {
      await app.waitFor("id:assistant-quick-practice");
      await app.press("id:assistant-quick-practice");
    }
    await app.waitFor("id:assistant-next-step-write");
    await app.type("id:assistant-next-step-write", "主动复述");
    await app.press("id:assistant-next-step-reveal");
    await app.waitFor("id:assistant-next-step-attempt");
    await app.press("id:assistant-next-step-primary");
    await app.waitFor("id:article-document");
    await app.waitFor("id:reader-return-btn");
    await app.press("id:reader-return-btn");
    await app.waitFor("id:learning-assistant-view");
    expect(app.storage()["assistant.lastAction"]).toBeUndefined();
    await app.waitFor("id:assistant-next-step-answer");
    await app.waitUntil(() => Boolean(visible(app, "assistant-next-step-attempt")));
    expect(app.texts().join(" ")).toContain("我的回答「主动复述」");
    expect(app.shows("id:assistant-practice-close")).toBe(manual);
    expect(app.storage()["assistant.practiceRequests"]).toBe(manual ? "1" : undefined);
    if (manual) await shot(app, "practice-return");
    await app.press("id:assistant-next-step-discuss");
    await app.waitUntil(() => app.storage()["assistant.usedSource"] === "yes");
    if (!visible(app, "assistant-next-step-answer")) await app.press("id:assistant-jump-study");
    await app.waitUntil(() => Boolean(visible(app, "assistant-next-step-practice")));
    await app.press("id:assistant-next-step-practice");
    await app.waitUntil(() => app.storage()["assistant.lastAction"] === "highlight:h-demo/snooze/24");
    await app.waitUntil(() => !app.shows("id:assistant-next-step-answer"));
  });
}

for (const [locale, topic, text] of [
  ["zh-CN", "基数", "这里算的是完成研究的人。"], ["zh-TW", "基準", "只計入完成研究的人。"],
  ["en", "based on", "Those who finished the study."], ["ja", "何を基準", "研究を終えた人です。"],
] as const) {
  test(locale + " 百分比重答后带着自己的理解回读，第二问单独点评", async () => {
    const width = 440, height = 844;
    using app = await open("./AssistantStudy.tsx", { platform: "windows", locale, width, height,
      storage: { "assistant.scenario": "percent-review" }, reducedMotion: true });
    await app.setViewport(width, height);
    const input = "id:assistant-next-step-write", reveal = "id:assistant-next-step-reveal";
    await app.waitFor(input);
    await app.type(input, "58.5%");
    await app.press(reveal);
    await app.waitFor("id:assistant-recall-retry");
    expect(app.texts().join(" ")).toContain("1.5");
    expect(app.shows("id:assistant-reflection")).toBe(false);
    expect(app.shows("id:assistant-study-question")).toBe(false);
    const insideCard = () => {
      const card = app.layout("id:assistant-next-step-card")!;
      for (const name of ["next-step-next", "next-step-practice", "next-step-primary", "next-step-discuss"]) {
        fits(app, name, width);
        const box = app.layout("id:assistant-" + name)!;
        expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width - 12);
      }
    };
    insideCard();
    await shot(app, "retry-" + locale);
    await app.press("id:assistant-recall-retry");
    await app.waitFor(input);
    expect(app.texts().join(" ")).not.toContain("60%");
    await app.type(input, "６０　％");
    await app.press(reveal);
    await app.waitFor("id:assistant-reflection");
    expect(app.texts().join(" ")).toContain(topic);
    fits(app, "reflection", width);
    insideCard();
    expect(app.storage()["assistant.question"]).toBeUndefined();
    await app.type("id:assistant-reflection", text);
    await app.press("id:assistant-next-step-primary");
    await app.waitFor("id:reader-return-btn");
    await app.press("id:reader-return-btn");
    await app.waitFor("id:assistant-reflection");
    expect(app.storage()["assistant.lastAction"]).toBeUndefined();
    expect(app.storage()["assistant.question"]).toBeUndefined();
    insideCard();
    await shot(app, "reflection-" + locale);
    if (locale === "ja") await app.submit("id:assistant-reflection");
    else await app.press("id:assistant-next-step-discuss");
    await app.waitFor("id:assistant-study-open-h-demo");
    await settled(app, "assistant-context-h-demo");
    expect(app.shows("id:assistant-evidence-h-demo")).toBe(false);
    fits(app, "context-h-demo", width);
    await app.press("id:assistant-context-h-demo");
    await app.waitFor("id:assistant-evidence-h-demo");
    expect(app.texts().join(" ")).toContain("The final survey");
    expect(app.texts().join(" ")).toContain("did not complete the survey.");
    await settled(app, "assistant-evidence-h-demo");
    await shot(app, "context-" + locale);
    await app.press("id:assistant-context-h-demo");
    await app.waitFor("id:assistant-evidence-h-demo", { state: "gone" });
    await app.press("id:assistant-study-open-h-demo");
    await app.waitFor("id:reader-return-btn");
    const material = JSON.parse(app.storage()["assistant.study"]!).material;
    expect(material.cue).toContain(topic);
    expect(material.cue).not.toContain("____");
    expect(material.attempt).toBe(text);
    expect(material.quote).toContain("not everyone");
    expect(app.storage()["assistant.question"]).toContain(text);
    expect(app.storage()["assistant.questionCount"]).toBe("1");
  });
}

test("zh-CN 长划线在核对和追问时可按需展开，保留末尾和完整作答", async () => {
  const width = 440;
  using app = await open("./AssistantStudy.tsx", { platform: "windows", locale: "zh-CN", width, height: 844,
    storage: { "assistant.scenario": "long-review" }, reducedMotion: true });
  await app.setViewport(width, 844);
  await app.waitFor("id:assistant-next-step-write");
  await app.type("id:assistant-next-step-write", "先回想，再对照");
  await app.press("id:assistant-next-step-reveal");
  await app.waitFor("id:assistant-next-step-answer");
  await shot(app, "long-review");
  const compact = app.layout("id:assistant-next-step-answer")!;
  expect(compact.height).toBeLessThan(288);
  fits(app, "next-step-discuss", width);
  await app.press("id:assistant-review-expand");
  await app.waitUntil(() => app.layout("id:assistant-next-step-answer")!.height > compact.height + 180);
  expect(app.texts().join(" ")).toContain("最后再检查遗漏。");
  await app.press("id:assistant-review-expand");
  await app.waitUntil(() => Boolean(visible(app, "assistant-next-step-discuss")));
  await app.press("id:assistant-next-step-discuss");
  await app.waitFor("id:assistant-study-open-h-demo");
  await app.waitUntil(() => Boolean(visible(app, "assistant-study-open-h-demo")));
  const material = JSON.parse(app.storage()["assistant.study"]!).material;
  expect(material.quote.length).toBeGreaterThan(600);
  expect(material.quote.endsWith("check for gaps.")).toBe(true);
  expect(material.translation.endsWith("最后再检查遗漏。")).toBe(true);
  expect(material.attempt).toBe("先回想，再对照");
  const small = app.layout("id:ai-user-source-quote")!.height;
  expect(small).toBeLessThan(115);
  expect(app.shows("id:assistant-context-h-demo")).toBe(false);
  await settled(app, "assistant-quote-expand");
  await shot(app, "long-reply");
  await app.press("id:assistant-quote-expand");
  await app.waitFor("text:收起摘录");
  await app.waitUntil(() => app.layout("id:ai-user-source-quote")!.height > small + 160);
  await settled(app, "assistant-quote-expand");
  await shot(app, "long-open");
  await app.press("id:assistant-quote-expand");
  await app.waitFor("text:收起摘录", { state: "gone" });
  await app.waitUntil(() => app.layout("id:ai-user-source-quote")!.height <= small + 1);
  await shot(app, "long-fold");
  await settled(app, "assistant-study-open-h-demo");
  await app.press("id:assistant-study-open-h-demo");
  await app.waitFor("id:reader-return-btn");
});

test("空书库没有伪造内容", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 860, height: 740 });
  await app.waitFor("id:learning-assistant-view");
  expect(app.shows("id:assistant-next-step-card")).toBe(false);
  await app.press("id:assistant-quick-practice");
  await app.waitFor("id:assistant-practice-notice");
  expect(app.storage()["assistant.question"]).toBeUndefined();
  expect(app.shows("id:assistant-next-step-card")).toBe(false);
});

test("核对后明天练，下一项不泄露上一项的状态", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 860, height: 740, storage: { "assistant.scenario": "review" } });
  await app.waitFor("id:assistant-next-step-reveal");
  expect(app.texts().join(" ")).toContain("____");
  expect(app.texts().join(" ").includes("active recall")).toBe(false);
  expect(app.shows("id:assistant-next-step-answer")).toBe(false);
  await shot(app, "cue");
  await app.press("id:assistant-next-step-reveal");
  await app.waitFor("id:assistant-next-step-answer");
  expect(app.texts().join(" ")).toContain("active recall");
  expect(app.shows("id:assistant-next-step-reveal")).toBe(false);
  expect(app.shows("id:assistant-study-question")).toBe(false);
  await shot(app, "answer");
  await app.press("id:assistant-next-step-practice");
  await app.waitUntil(() => app.storage()["assistant.lastAction"] === "highlight:h-demo/snooze/24");
  await app.waitFor("text:给你读过的文章留一道问题");
  expect(app.shows("id:assistant-next-step-answer")).toBe(false);
  expect(app.shows("id:assistant-next-step-translation-toggle")).toBe(false);
  expect(app.texts().join(" ")).toContain("如何记下一本书");
  expect(app.texts().join(" ")).toContain("合上书以后");
  await shot(app, "reading");
  await app.press("id:assistant-next-step-swap");
  await app.waitUntil(() => !app.shows("id:assistant-next-step-card"));
});

test("想起来了只记录回忆", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 765, height: 730, storage: { "assistant.scenario": "review" } });
  await app.waitFor("id:assistant-next-step-write");
  await app.type("id:assistant-next-step-write", "Active recall");
  await app.press("id:assistant-next-step-reveal");
  await app.waitFor("text:和原文一致");
  await app.press("text:换个场景");
  await app.waitFor("id:assistant-study-open-h-demo");
  const material = JSON.parse(app.storage()["assistant.study"]!).material;
  expect(material.cue).toBeUndefined();
  expect(material.attempt).toBeUndefined();
  expect(app.storage()["assistant.lastAction"]).toBeUndefined();
  await app.press("id:assistant-jump-study");
  await app.waitUntil(() => Boolean(visible(app, "assistant-next-step-next")));
  await app.press("id:assistant-next-step-next");
  await app.waitUntil(() => app.storage()["assistant.lastAction"] === "highlight:h-demo/recalled/0");
});

test("追问接着原句和本次作答练习", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 765, height: 730, storage: { "assistant.scenario": "review" } });
  await app.waitFor("id:assistant-next-step-write");
  expect(app.texts().join(" ").includes("Active recall")).toBe(false);
  await app.type("id:assistant-next-step-write", "主动复述");
  await app.press("id:assistant-next-step-reveal");
  await app.waitFor("text:帮我看看");
  await app.press("id:assistant-next-step-discuss");
  await app.waitUntil(() => app.storage()["assistant.usedSource"] === "yes");
  expect(JSON.parse(app.storage()["assistant.study"]!).kind).toBe("practice");
  expect(app.storage()["assistant.language"]).toBe("zh-CN");
  await app.waitFor("id:assistant-study-open-h-demo");
  expect(app.shows("id:assistant-pick-discuss-h-demo")).toBe(false);
  await app.press("id:assistant-study-open-h-demo");
  await app.waitFor("id:article-document");
  expect(app.storage()["assistant.sourceId"]).toBe("h-demo");
  expect(app.storage()["assistant.lastAction"]).toBeUndefined();
  await app.press("id:reader-return-btn");
  await app.waitFor("id:assistant-study-open-h-demo");
  expect(app.texts().join(" ")).toContain("我的回答「主动复述」");
});

for (const locale of ["zh-CN", "zh-TW", "en", "ja"]) {
  test("助理窄窗操作可见 · " + locale, async () => {
    const width = 440;
    using app = await open("./AssistantStudy.tsx", { platform: "windows", locale, width, height: 790, colorScheme: "dark", storage: { "assistant.scenario": "review" } });
    await app.setViewport(width, 790);
    await app.waitFor("id:assistant-next-step-reveal");
    for (const name of ["header-persona-btn","memory-btn","pick-now-btn","next-step-reveal","next-step-defer","next-step-swap","next-step-translation-toggle"]) fits(app, name, width);
    await app.press("id:assistant-next-step-translation-toggle");
    await app.waitFor("id:assistant-next-step-translation-hint");
    fits(app, "next-step-translation-hint", width);
    fits(app, "next-step-write", width);
    fits(app, "next-step-reveal", width);
    await shot(app, "hint-" + locale);
    await app.press("id:assistant-next-step-reveal");
    await app.waitFor("id:assistant-next-step-answer");
    await shot(app, "narrow-" + locale);
    for (const name of ["next-step-next","next-step-practice","next-step-primary","next-step-discuss"]) fits(app, name, width);
  });
}

test("长聊天顶部能找到今日建议，原文返回同一条聊天", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 900, height: 720,
    storage: { "assistant.scenario": "history" }, reducedMotion: true });
  await app.waitFor("id:assistant-jump-study");
  await app.press("id:assistant-jump-study");
  await app.waitUntil(() => Boolean(visible(app, "assistant-next-step-card")));
  await app.waitFor("id:assistant-scroll-bottom-pill");
  const conversation = app.layout("id:assistant-conversation-scroll")!;
  expect(app.layout("id:assistant-scroll-bottom-pill")!.y)
    .toBeGreaterThanOrEqual(conversation.y + conversation.height - 1);
  await app.type("text:这周我读到了哪些相反的观点？", "未发送的自己的问题");
  await app.scroll("id:assistant-conversation-scroll", 1080);
  await app.waitUntil(() => !visible(app, "assistant-next-step-card"));
  const frames = Array.from({ length: 24 }, (_, i) => `assistant-turn-history-${i + 1}`);
  const id = frames.find((turn) => visible(app, turn) && visible(app, turn)!.y > 78)!;
  expect(id).toBeTruthy();
  const before = visible(app, id)!.y;
  await app.press("id:assistant-jump-study");
  await app.waitUntil(() => Boolean(visible(app, "assistant-next-step-card")));
  await shot(app, "from-history");
  await app.press("id:assistant-next-step-primary");
  await app.waitFor("id:article-scroll");
  expect(app.texts().join(" ")).toContain("这是建议链接打开的合成原文。");
  await app.waitUntil(() => app.storage()["assistant.lastAction"] === "article:a1/open/0");
  await app.press("id:reader-return-btn");
  await app.waitFor("id:learning-assistant-view");
  await app.waitUntil(() => Math.abs((visible(app, id)?.y ?? 10000) - before) <= 3);
  await app.press("id:ai-composer-send");
  await app.waitUntil(() => app.storage()["assistant.question"] === "未发送的自己的问题");
});

test("长聊天的三条快捷练习均可操作", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 540, height: 780,
    storage: { "assistant.scenario": "history" }, reducedMotion: true });
  await app.waitFor("id:assistant-quick-five");
  fits(app, "quick-practice", 540);
  await app.press("id:assistant-quick-practice");
  await app.waitFor("id:assistant-practice-close");
  await app.waitUntil(() => Boolean(visible(app, "assistant-next-step-write")));
  expect(app.storage()["assistant.excluded"]).toBe("article:a1");
  expect(app.storage()["assistant.question"]).toBeUndefined();
  expect(app.texts().join(" ").includes("active recall")).toBe(false);
  await app.press("id:assistant-next-step-reveal");
  await app.waitFor("id:assistant-next-step-answer");
  expect(app.texts().join(" ")).toContain("主动回忆");
  expect(app.texts().join(" ")).toContain("active recall");
  await shot(app, "practice-from-history");
  await app.press("id:assistant-practice-close");
  await app.waitFor("text:给你读过的文章留一道问题");
  expect(app.storage()["assistant.lastAction"]).toBeUndefined();
  const actions = [["five", "我只有五分钟"], ["compare", "找个不同观点"]] as const;
  for (const [index, [id, sample]] of actions.entries()) {
    fits(app, `quick-${id}`, 540);
    await app.press(`id:assistant-quick-${id}`);
    await app.waitUntil(() => app.storage()["assistant.questionCount"] === String(index + 1));
    expect(app.storage()["assistant.question"]).toBe(sample);
    if (id === "compare") expect(app.storage()["assistant.compareRead"]).toBe("true");
    await app.waitFor(`id:assistant-turn-a-${index}`);
  }
});

test("临时练习的明天再练写给网页划线，保留当天的阅读建议", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "windows", locale: "zh-CN", width: 440, height: 790,
    storage: { "assistant.scenario": "history" }, reducedMotion: true });
  await app.setViewport(440, 790);
  await app.press("id:assistant-quick-practice");
  await app.waitFor("id:assistant-practice-close");
  await app.waitUntil(() => Boolean(visible(app, "assistant-next-step-reveal")));
  fits(app, "practice-close", 440);
  await app.press("id:assistant-next-step-reveal");
  await app.press("id:assistant-next-step-practice");
  await app.waitFor("text:给你读过的文章留一道问题");
  expect(app.storage()["assistant.lastAction"]).toBe("highlight:h-demo/snooze/24");
  expect(app.shows("id:assistant-practice-close")).toBe(false);
  expect(app.storage()["assistant.question"]).toBeUndefined();
});

test("zh-CN 主动推荐用原句提问，打开的是刚才看到的那一段", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 500, height: 820,
    storage: { "assistant.scenario": "daily" }, reducedMotion: true });
  await app.setViewport(500, 820);
  await app.waitFor("id:assistant-next-step-primary");
  const texts = app.texts().join(" ");
  expect(texts).toContain("学生占 62%");
  expect(texts).toContain("基数");
  expect(texts).toContain("阅读笔记");
  expect(texts).toContain("从这段读起");
  fits(app, "next-step-primary", 500);
  await shot(app, "daily-zh-CN");
  await app.press("id:assistant-next-step-primary");
  await app.waitFor("id:article-document");
  await app.wait(350);
  const doc = app.layout("id:article-document")!;
  const position = (app.layout("id:article-scroll")!.y - doc.y) / doc.height;
  expect(position).toBeGreaterThan(0.54);
  expect(position).toBeLessThan(0.77);
  expect(app.storage()["assistant.lastAction"]).toBe("article:a1/open/0");
  await shot(app, "daily-article-zh-CN");
});

test("zh-CN 从主动导读的短答回到原句，保留本轮阅读进度", async () => {
  const width = 440;
  using app = await open("./AssistantStudy.tsx", { platform: "windows", locale: "zh-CN", width, height: 820,
    storage: { "assistant.scenario": "daily", "assistant.slowList": "1" }, reducedMotion: true });
  await app.setViewport(width, 820);
  await app.waitFor("id:assistant-next-step-discuss");
  await app.press("id:assistant-next-step-discuss");
  await app.waitFor("id:assistant-study-open-a1");
  const material = JSON.parse(app.storage()["assistant.study"]!);
  expect(material.id).toBe("a1");
  expect(material.quote).toBe("四周后，在同一道问题上能举出例子的学生占 62%。");
  expect(app.storage()["assistant.question"]).toBe("基数是什么？换个基数，结论还成立吗？");
  await app.waitUntil(() => Boolean(visible(app, "assistant-study-open-a1")));
  fits(app, "study-open-a1", width);
  expect(app.shows("id:assistant-pick-discuss-a1")).toBe(false);
  await app.press("id:assistant-study-open-a1");
  await app.waitFor("id:article-document");
  await app.wait(350);
  const doc = app.layout("id:article-document")!;
  const position = (app.layout("id:article-scroll")!.y - doc.y) / doc.height;
  expect(position).toBeGreaterThan(0.54);
  expect(position).toBeLessThan(0.77);
  expect(app.storage()["assistant.lastAction"]).toBeUndefined();
  expect(app.storage()["assistant.listPhase"]).toBe("loading");
});

test("选读反馈跟随原句，写入失败能重试，少推后移走重复的主动建议", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 810, height: 1120,
    storage: { "assistant.scenario": "feedback" }, reducedMotion: true });
  await app.waitFor("id:assistant-next-step-card");
  await app.press("id:assistant-quick-five");
  await app.waitFor("id:assistant-pick-like-a1");
  await app.press("id:assistant-pick-like-a1");
  await app.waitUntil(() => app.storage()["assistant.feedback"] === "more_like/1");
  expect(app.texts().join(" ")).not.toContain("已记住偏好");
  await app.press("id:assistant-pick-like-a1");
  await app.waitFor("text:已记住偏好");
  expect(app.storage()["assistant.feedback"]).toBe("more_like/2");
  expect(app.storage()["assistant.evidence"]).toContain("留给下次练习。");
  expect(app.storage()["assistant.evidence"]).not.toContain("这是整篇摘要");
  await app.press("id:assistant-pick-less-a1");
  await app.waitUntil(() => app.storage()["assistant.feedback"] === "not_interested/3");
  await app.waitUntil(() => !app.shows("id:assistant-pick-open-a1") && !app.shows("id:assistant-next-step-card"));
});

test("zh-CN 五分钟单篇选读在窄窗展示三行以后的关键条件", async () => {
  const width = 440;
  using app = await open("./AssistantStudy.tsx", { platform: "windows", locale: "zh-CN", width, height: 820,
    storage: { "assistant.scenario": "timed" }, reducedMotion: true });
  await app.setViewport(width, 820);
  await app.press("id:assistant-quick-five");
  await app.waitFor("id:assistant-pick-open-a1");
  await app.waitUntil(() => Boolean(visible(app, "assistant-pick-text-a1")));
  fits(app, "pick-text-a1", width);
  fits(app, "pick-open-a1", width);
  expect(app.layout("id:assistant-pick-text-a1")!.height).toBeGreaterThan(65);
  expect(app.texts().join(" ")).toContain("留给下次练习。");
  fits(app, "pick-discuss-a1", width);
  expect(app.texts().join(" ")).toContain("作者给了什么证据");
  await shot(app, "five-narrow");
  await app.type("text:这周我读到了哪些相反的观点？", "我的问题先留在这里");
  await app.press("id:assistant-pick-discuss-a1");
  await app.waitUntil(() => app.storage()["assistant.questionCount"] === "2");
  const prompt = app.storage()["assistant.question"]!;
  const material = JSON.parse(app.storage()["assistant.study"]!);
  expect(material.kind).toBe("passage");
  expect(material.title).toBe("给你读过的文章留一道问题");
  expect(material.sourceName).toBe("Learning Notes");
  expect(material.quote).toContain("留给下次练习。");
  expect(material.quote).not.toContain("这是整篇摘要");
  expect(prompt).toBe("作者给了什么证据？还有别的解释吗？");
  await app.waitFor("id:assistant-study-open-a1");
  await app.waitUntil(() => Boolean(visible(app, "assistant-study-open-a1")));
  fits(app, "study-open-a1", width);
  expect(app.texts().join(" ")).toContain("Study fixture");
  const quote = app.layout("id:ai-user-source-quote")!;
  expect(quote.height).toBeGreaterThan(65);
  expect(quote.x + quote.width).toBeLessThanOrEqual(width + 0.5);
  await shot(app, "study-answer");
  await app.press("id:ai-composer-send");
  await app.waitUntil(() => app.storage()["assistant.question"] === "我的问题先留在这里");
  expect(app.storage()["assistant.study"]).toBe("null");
  expect(app.storage()["assistant.language"]).toBe("zh-CN");
});

for (const locale of ["zh-TW", "en", "ja"]) {
  test("五分钟选读的原句和追问可操作 · " + locale, async () => {
    const width = 440;
    using app = await open("./AssistantStudy.tsx", { platform: "windows", locale, width, height: 820,
      storage: { "assistant.scenario": "timed" }, reducedMotion: true });
    await app.setViewport(width, 820);
    await app.press("id:assistant-quick-five");
    await app.waitFor("id:assistant-pick-discuss-a1");
    await app.waitUntil(() => Boolean(visible(app, "assistant-pick-open-a1")));
    for (const name of ["pick-text-a1", "pick-discuss-a1", "pick-open-a1"]) fits(app, name, width);
    const texts = app.texts().join(" ");
    expect(texts).toContain(locale === "ja" ? "関心のある話題" : locale === "en" ? "Your interests" : "關注領域");
    expect(texts).toContain("Reading notes");
    expect(texts).not.toContain("你想多看关于阅读笔记的内容");
    await shot(app, "five-narrow-" + locale);
    await app.press("id:assistant-pick-discuss-a1");
    await app.waitUntil(() => app.storage()["assistant.questionCount"] === "2");
    expect(app.storage()["assistant.language"]).toBe(locale);
    expect(JSON.parse(app.storage()["assistant.study"]!).quote).toContain("留给下次练习。");
    expect(app.storage()["assistant.question"]).not.toContain("留给下次练习。");
    expect(app.storage()["assistant.question"]).not.toContain("作者给了什么证据");
    await app.waitFor("id:assistant-study-open-a1");
    await app.waitUntil(() => Boolean(visible(app, "assistant-study-open-a1")));
    fits(app, "study-open-a1", width);
  });
}

test("zh-CN 五分钟选读识别跨粗体和链接的原句，打开 Markdown 长文后滚到该段", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 770, height: 770,
    storage: { "assistant.scenario": "timed" }, reducedMotion: true });
  await app.press("id:assistant-quick-five");
  await app.waitFor("id:assistant-pick-open-a1");
  expect(app.storage()["assistant.quickRead"]).toBe("zh-CN//");
  expect(app.texts().join(" ")).toContain("一个你仍然回答不了的问题");
  expect(app.texts().join(" ")).toContain("从这段读起");
  await shot(app, "five-minutes");
  await app.press("id:assistant-pick-open-a1");
  await app.waitFor("id:article-document");
  await app.wait(350);
  const doc = app.layout("id:article-document")!;
  const position = (app.layout("id:article-scroll")!.y - doc.y) / doc.height;
  expect(position).toBeGreaterThan(0.54);
  expect(position).toBeLessThan(0.77);
  await shot(app, "five-minutes-article");
});

test("zh-CN 两段对照原句在窄窗可读，第二段能直接打开到原文位置", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 480, height: 810,
    storage: { "assistant.scenario": "timed" }, reducedMotion: true });
  await app.setViewport(480, 810);
  await app.waitFor("id:assistant-quick-compare");
  await app.press("id:assistant-quick-compare");
  await app.waitFor("id:assistant-compare-open-a1");
  expect(app.storage()["assistant.compareRead"]).toBe("true");
  const texts = app.texts().join(" ");
  expect(texts).toContain("哪些问题");
  expect(texts).toContain("一个你仍然回答不了的问题");
  expect(texts).toContain("看不出分歧");
  expect(texts).toContain("本地选读");
  expect(app.shows("id:assistant-pick-open-a1")).toBe(false);
  fits(app, "compare-open-h-demo", 480);
  fits(app, "compare-open-a1", 480);
  await shot(app, "compare-zh-CN");
  await app.press("id:assistant-compare-open-a1");
  await app.waitFor("id:article-document");
  await app.wait(350);
  const position = (app.layout("id:article-scroll")!.y - app.layout("id:article-document")!.y)
    / app.layout("id:article-document")!.height;
  expect(position).toBeGreaterThan(0.54);
  expect(position).toBeLessThan(0.77);
});

test("点旧对话的第一段重查后来剪藏的原文，不写复习反馈", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 640, height: 800,
    storage: { "assistant.scenario": "timed" }, reducedMotion: true });
  await app.waitFor("id:assistant-quick-compare");
  await app.press("id:assistant-quick-compare");
  await app.waitFor("id:assistant-compare-open-h-demo");
  await app.press("id:assistant-compare-open-h-demo");
  await app.waitFor("id:article-document");
  expect(app.storage()["assistant.sourceId"]).toBe("h-demo");
  expect(app.texts().join(" ")).toContain("从另一篇剪藏打开");
  expect(app.storage()["assistant.lastAction"]).toBeUndefined();
  await app.press("id:reader-return-btn");
  await app.waitFor("id:assistant-compare-open-a1");
});

test("只有一道划线时可重抽，同题不沿用上次揭晓与草稿", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 760, height: 740,
    storage: { "assistant.scenario": "review" }, reducedMotion: true });
  const quick = "id:assistant-quick-practice";
  const input = "id:assistant-next-step-write";
  const button = "id:assistant-next-step-reveal";
  const revealed = "id:assistant-next-step-answer";
  const answer = "id:assistant-next-step-attempt";
  const toggle = "id:assistant-next-step-translation-toggle";
  const hint = "id:assistant-next-step-translation-hint";
  await app.waitFor(quick);
  await app.press(quick);
  await app.waitUntil(() => app.storage()["assistant.practiceRequests"] === "1");
  await app.waitFor("id:assistant-practice-close");
  expect(app.shows(hint)).toBe(false);
  expect(app.texts().join(" ")).not.toContain("第一周，学生们在日记里写下了");
  await app.type(input, "上一轮没有提交的笔记");
  await app.press(toggle);
  await app.waitFor(hint);
  expect(app.texts().join(" ")).toContain("第一周，学生们在日记里写下了");
  expect(app.texts().join(" ")).not.toContain("active recall");
  expect(app.shows(revealed)).toBe(false);

  await app.press(quick);
  await app.waitUntil(() => app.storage()["assistant.practiceRequests"] === "2");
  await app.waitFor(input);
  expect(app.storage()["assistant.excluded"]).toBe("highlight:h-demo");
  expect(app.shows(hint)).toBe(false);
  expect(app.texts().join(" ")).not.toContain("active recall");
  await app.type(input, "Active recall");
  await app.press(toggle);
  await app.waitFor("text:收起译文");
  await app.press(toggle);
  await app.waitFor("text:看译文提示");
  expect(app.shows(hint)).toBe(false);
  await app.press(button);
  await app.waitFor("text:和原文一致");
  await app.type("id:assistant-reflection", "只留在这一轮的理解");
  await app.press(quick);
  await app.waitUntil(() => app.storage()["assistant.practiceRequests"] === "3");
  await app.waitFor(input);
  expect(app.shows(revealed)).toBe(false);
  expect(app.texts().join(" ")).not.toContain("active recall");
  await app.press(button);
  await app.waitFor(revealed);
  expect(app.shows(answer)).toBe(false);
});

test("用卡片上显示的主题能找到选读，不匹配被替换的旧理由", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 720, height: 760,
    storage: { "assistant.scenario": "timed" }, reducedMotion: true });
  await app.press("id:assistant-quick-five");
  await app.waitFor("id:assistant-pick-open-a1");
  await app.press("id:ai-composer-tools");
  await app.press("text:搜索对话内容（⌘⇧F）");
  await app.waitFor("id:assistant-find-bar");
  await app.type("id:assistant-find-bar", "Reading notes");
  await app.waitFor("text:1/1");
  await app.clear("id:assistant-find-bar");
  await app.type("id:assistant-find-bar", "你想多看关于阅读笔记的内容");
  await app.waitFor("text:无匹配");
});

test("搜索对话跳至首个真实命中，回车与上下按钮循环定位", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 720, height: 720,
    storage: { "assistant.scenario": "search" }, reducedMotion: true });
  await app.waitFor("id:ai-composer-tools");
  await app.press("id:ai-composer-tools");
  await app.press("text:搜索对话内容（⌘⇧F）");
  await app.waitFor("id:assistant-find-bar");
  const first = "assistant-turn-history-2";
  const second = "assistant-turn-history-12";
  const third = "assistant-turn-history-20";
  const check = async (label: string, id: string) => {
    await app.waitFor(`text:${label}`);
    await app.waitUntil(() => Boolean(visible(app, id)));
  };

  await app.type("id:assistant-find-bar", "月相样本");
  await check("1/3", first);
  await app.keyboard.press("enter");
  await check("2/3", second);
  await app.press("label:下一处");
  await check("3/3", third);
  await app.press("label:下一处");
  await check("1/3", first);
  await app.press("label:上一处");
  await check("3/3", third);
  await app.clear("id:assistant-find-bar");
  await app.type("id:assistant-find-bar", "没有这条记录");
  await app.waitFor("text:无匹配");
  expect(visible(app, third)).toBeTruthy();
});

test("助理书籍建议在下载或本地文件失败后可重试，成功时保留原书位置", async () => {
  const { sipApi } = await import("../src/api/client");
  const { activeChannel } = await import("../src/store/appStore");
  const {
    activeBookDetail, activeBookLoading, bookAppearance, bookQuickPrompts,
    DEFAULT_BOOK_APPEARANCE, openBookReader, parseBookDeepLink,
  } = await import("../src/store/bookStore");
  const originalGetBook = sipApi.getBookDetail;
  const originalFetch = globalThis.fetch;
  const previous = {
    channel: activeChannel(), detail: activeBookDetail(), loading: activeBookLoading(),
    appearance: bookAppearance(), prompts: bookQuickPrompts(),
  };
  const book = {
    id: "book-demo", filePath: "/fixture/missing.pdf", fileName: "missing.pdf", format: "pdf",
    fileSize: 123, fileHash: "synthetic", title: "示例书籍", author: "作者", language: "zh",
    status: "reading" as const, progressFraction: 0.2, lastCfi: "", lastPage: 3, totalPages: 30,
    currentChapter: "第一章", readingSeconds: 50, isStarter: false, linkedOnly: false,
    sourceTag: "fixture", addedAt: 1, lastReadAt: 2, highlightCount: 1,
  };
  const detail = {
    book, bookUrl: "http://127.0.0.1:9521/book/book-demo?token=fixture", engineUrl: "about:blank",
    coverUrl: "", bookmarks: [], chats: [], draft: "", prompts: [], appearance: DEFAULT_BOOK_APPEARANCE,
  };
  const origin = { mode: "assistant" as const, label: "学习助理" };
  const target = parseBookDeepLink("sip://book/book-demo?page=19")!;
  let navigations = 0;
  let probes = 0;
  const read = () => openBookReader(target.bookId, { ...target, keepReturnStack: true,
    beforeNavigate: () => { navigations++; return true; },
  });

  try {
    activeChannel.set(origin);
    activeBookDetail.set(detail);
    sipApi.getBookDetail = async () => { throw new Error("模拟 WebDAV 下载失败"); };
    globalThis.fetch = async (_url, request) => {
      expect(new Headers(request?.headers).get("range")).toBe("bytes=0-0");
      probes++;
      return new Response("Not Found", { status: 404 });
    };

    expect(await read()).toBe(false);
    expect(activeChannel()).toBe(origin);
    expect(activeBookLoading()).toBe(false);
    expect(probes).toBe(0);

    sipApi.getBookDetail = async () => detail;
    expect(await read()).toBe(false);
    expect(activeChannel()).toBe(origin);
    expect(activeBookLoading()).toBe(false);
    expect(probes).toBe(1);
    expect(navigations).toBe(0);

    let startProbe!: () => void;
    const started = new Promise<void>((resolve) => { startProbe = resolve; });
    let completeProbe!: (result: Response) => void;
    const pending = new Promise<Response>((resolve) => { completeProbe = resolve; });
    globalThis.fetch = async () => { startProbe(); return pending; };
    const retry = read();
    await started;
    expect(activeChannel()).toBe(origin);
    expect(navigations).toBe(0);
    completeProbe(new Response("x", { status: 206 }));
    expect(await retry).toBe(true);
    expect(navigations).toBe(1);
    expect(activeChannel().mode).toBe("book-reader");
    expect(activeBookDetail()?.book.lastPage).toBe(19);
  } finally {
    sipApi.getBookDetail = originalGetBook;
    globalThis.fetch = originalFetch;
    activeChannel.set(previous.channel);
    activeBookDetail.set(previous.detail);
    activeBookLoading.set(previous.loading);
    bookAppearance.set(previous.appearance);
    bookQuickPrompts.set(previous.prompts);
  }
});
