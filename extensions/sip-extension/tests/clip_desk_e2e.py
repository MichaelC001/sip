"""
[INPUT]: 临时 Chromium 用户目录、合成正文与字幕、隔离的回环代理。
[OUTPUT]: 验证预览、逐字提交、离线重启和学习笔记的时间点。
[POS]: 使用打包后的扩展页面。断网及模型返回由测试进程模拟。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
from pathlib import Path
from tempfile import TemporaryDirectory
import os
from playwright.sync_api import expect, sync_playwright
from reading_e2e import fixture_server, set_settings, PARA_ONE

folder = Path(__file__).resolve().parents[1] / ".output/chrome-mv3"
evidence = Path(os.environ["SIP_EXT_EVIDENCE"])
evidence.mkdir(exist_ok=True, parents=True)


def launch(pw, profile, fixture):
    context = pw.chromium.launch_persistent_context(
        profile, channel="chromium", headless=True, locale="zh-CN",
        viewport={"width": 1210, "height": 820}, ignore_default_args=["--disable-extensions"],
        args=[f"--disable-extensions-except={folder}", f"--load-extension={folder}",
              f"--proxy-server={fixture.origin}", "--proxy-bypass-list=<-loopback>",
              "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
              "--disable-background-networking", "--disable-sync", "--disable-quic"])
    context.set_default_timeout(5000)
    worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker")
    set_settings(worker, fixture.origin, smartMergeCaptions=False)
    context.on("weberror", lambda err: print("ERROR", err.error))
    return context, worker


def menu(page, worker):
    popup = page.context.new_page()
    popup.set_viewport_size({"width": 348, "height": 570})
    page.bring_to_front()
    popup.goto(worker.url.rsplit("/", 1)[0] + "/popup.html")
    popup.locator("#clip-more").click()
    return popup


def open_desk(popup, selector):
    with popup.context.expect_page() as event:
        popup.locator(selector).click()
    desk = event.value
    desk.wait_for_load_state()
    expect(desk.locator("#workspace:visible,#outbox:visible")).to_have_count(1)
    return desk


def article(page, worker, fixture):
    page.goto(fixture.origin + "/article")
    page.evaluate("""() => {
      document.title = "让阅读变成可以复习的笔记";
      document.querySelector('article').insertAdjacentHTML('beforeend',
        '<h2>Keep the source</h2><pre><code class="language-js">const x = 1;\\n  return x;</code></pre>');
    }""")
    popup = menu(page, worker)
    popup.locator(".wrap").screenshot(path=evidence / "clip-menu.png")
    desk = open_desk(popup, "#preview")
    expect(desk.locator("#content")).to_contain_text(PARA_ONE)
    expect(desk.locator("#content pre")).to_contain_text("return x")
    assert not fixture.bodies("/api/clip/ingest")
    desk.screenshot(path=evidence / "clip-preview.png")
    desk.locator("#edit").click()
    original = desk.locator("#md").input_value()
    assert "\n  return x;" in original and "QCCode" not in original
    assert fixture.origin + "/references" in original
    desk.locator("#md").fill('<img src="https://no.invalid/x" onerror="window.BAD=true">\n\n[x](javascript:alert(1))')
    desk.locator("#read").click()
    expect(desk.locator("#content img,#content [href],#content script")).to_have_count(0)
    desk.locator("#edit").click()
    changed = original + "\n\n## 阅读小记\n\n我想再读一遍。"
    desk.locator("#md").fill(changed)
    desk.locator("#title").fill("精读副本")
    desk.locator("#read").click()
    desk.locator("#save").click()
    expect(desk.locator("#open")).to_be_visible()
    saved, = fixture.bodies("/api/clip/ingest")
    assert saved["markdown"] == changed and saved["title"] == "精读副本"
    assert "html" not in saved and "sip_note=" in saved["url"]
    desk.close()
    print("PASS preview, safe rendering, fenced code, exact edited payload")
    fixture.bridge_disconnected.set()
    popup = menu(page, worker)
    expect(popup.locator("#btn-clip")).to_have_text("暂存")
    popup.locator("#clip-more").click()
    popup.locator("#btn-clip").click()
    for _ in range(40):
        if worker.evaluate("async()=> (await chrome.storage.local.get('sip.pendingClips.v1'))['sip.pendingClips.v1']?.length"):
            break
        page.wait_for_timeout(100)
    else:
        raise AssertionError("missing offline record")
    assert len(fixture.bodies("/api/clip/ingest")) == 1
    fixture.bridge_disconnected.clear()
    page.close()


def outbox(page, worker, fixture):
    page.goto(fixture.origin + "/references")
    popup = menu(page, worker)
    expect(popup.locator("#open-outbox span")).to_have_text("1")
    desk = open_desk(popup, "#open-outbox")
    expect(desk.locator(".row")).to_have_count(1)
    desk.screenshot(path=evidence / "clip-offline.png")
    worker.evaluate("""() => {
      globalThis.savedFetch = fetch;
      globalThis.fetch = async (input,init) => new URL(input).pathname === '/api/clip/ingest'
        ? Response.json({ok:true}) : savedFetch(input,init);
    }""")
    desk.locator("#retry").click()
    expect(desk.locator("#status")).to_contain_text("未收到文章编号")
    expect(desk.locator(".row")).to_have_count(1)
    worker.evaluate("() => { globalThis.fetch = savedFetch; }")
    desk.locator(".row button").first.click()
    expect(desk.locator(".empty")).to_be_visible()
    assert PARA_ONE in fixture.bodies("/api/clip/ingest")[-1]["html"]
    desk.close()
    print("PASS persisted across restart, missing acknowledgement retained, manual retry removed")


def notes(page, worker, fixture):
    page.route("https://www.youtube.com/**", lambda route: route.fulfill(content_type="text/html; charset=utf-8",
        body='<title>How memory works</title><div id="movie_player"><video class="html5-main-video"></video></div>'))
    page.goto("https://www.youtube.com/watch?v=study123456")
    page.wait_for_timeout(450)
    page.evaluate("""() => window.postMessage({source:'sip-yt-hook',type:'TIMEDTEXT',body:JSON.stringify({
      events:[{tStartMs:42000,dDurationMs:4000,segs:[{utf8:"Retrieval changes what we remember."}]},
      {tStartMs:77500,dDurationMs:4000,segs:[{utf8:"Ask a question before rereading."}]}]})},'*')""")
    page.wait_for_timeout(220)
    page.bring_to_front()
    page.keyboard.press("t")
    page.locator("#sip-ext-transcript-panel-host .search").fill("question")
    export = page.locator("[data-act=notes]")
    expect(export).to_contain_text("1 句")
    with page.context.expect_page() as event:
        export.click()
    filtered = event.value
    expect(filtered.locator("#content")).to_contain_text("Ask a question")
    expect(filtered.locator("#content")).not_to_contain_text("Retrieval changes")
    filtered.close()
    print("PASS only matching subtitles from the timeline")
    popup = menu(page, worker)
    desk = open_desk(popup, "#study-note")
    expect(desk.locator("#content")).to_contain_text("Retrieval changes")
    jump = desk.get_by_role("link", name="0:42")
    desk.context.route("https://www.youtube.com/**", lambda route: route.fulfill(
        content_type="text/html", body="<title>Time target</title>"))
    with desk.context.expect_page() as target:
        jump.click()
    target.value.wait_for_load_state()
    assert "v=study123456&t=42" in target.value.url
    target.value.close()
    desk.locator("#thought").fill("下一次阅读前，先试着回忆上一章。")
    if desk.locator("#translate").is_visible():
        desk.locator("#translate").click()
        expect(desk.locator("#translate")).to_be_hidden()
    desk.locator("#mode").select_option("translated")
    expect(desk.locator("#content")).not_to_contain_text("Retrieval changes")
    desk.locator("#mode").select_option("bilingual")
    worker.evaluate("""() => {
      const before=fetch;
      globalThis.fetch = async (input,init) => new URL(input).pathname==='/api/ext/ai/ask'
        ? Response.json({ok:true,answer:'- 主动回忆能改变记忆。\\n- 复习时，怎样用提问替代重读？'}) : before(input, init);
    }""")
    desk.locator("#outline").click()
    expect(desk.locator("#content")).to_contain_text("主动回忆")
    desk.locator("#thought").fill("下次读书前，先凭记忆复述上一章。")
    expect(desk.locator("#content")).to_contain_text("复述上一章")
    desk.screenshot(path=evidence / "study.png")
    desk.emulate_media(color_scheme="dark")
    desk.set_viewport_size({"width": 375, "height": 800})
    assert desk.evaluate("document.documentElement.scrollWidth<=innerWidth")
    desk.screenshot(path=evidence / "study-narrow.png")
    with desk.expect_download() as download:
        desk.locator("#download").click()
    assert "t=77" in download.value.path().read_text()
    desk.locator("#save").click()
    expect(desk.locator("#open")).to_be_visible()
    doc = fixture.bodies("/api/clip/ingest")[-1]
    for part in ("t=42", "主动回忆", "上一章", "Retrieval changes", "合成段落译文"):
        assert part in doc["markdown"]
    assert "sip_note=" in doc["url"]
    desk.locator("#save").click()
    desk.locator("#md").fill("第二份学习笔记，保留上一份的内容。")
    desk.locator("#stash").click()
    expect(desk.locator("#status")).to_contain_text("已暂存")
    desk.goto(desk.url.split("#")[0])
    desk.locator("#retry").click()
    expect(desk.locator(".empty")).to_be_visible()
    sent = fixture.bodies("/api/clip/ingest")
    assert sent[-1]["url"] != doc["url"] and "第二份" in sent[-1]["markdown"]
    print("PASS timed transcript, translation, personal and AI notes, narrow dark view, download, save")


def exercise():
    with fixture_server() as f, TemporaryDirectory() as user, sync_playwright() as playwright:
        ctx, sw = launch(playwright, user, f)
        try:
            article(ctx.pages[0], sw, f)
        finally:
            ctx.close()
        ctx, sw = launch(playwright, user, f)
        try:
            outbox(ctx.pages[0], sw, f)
            notes(ctx.pages[0], sw, f)
        finally:
            ctx.close()
        return f.bodies("/api/clip/ingest")


if __name__ == "__main__":
    exercise()
