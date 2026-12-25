"""
[INPUT]: 隔离 Chromium 配置、合成页面和浏览器本地视频流。
[OUTPUT]: 核对快捷键、选区交接、追问范围、字幕顺序和暂停归属。
[POS]: 加载打包的扩展页面。实测原生侧栏。另模拟开窗回执与 AI 服务。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
from tempfile import TemporaryDirectory
from playwright.sync_api import expect, sync_playwright
from clip_desk_e2e import launch, evidence
from reading_e2e import set_settings, fixture_server, QUOTE, drag_text


def check_native(page, worker, fixture):
    page.goto(fixture.origin + "/article")
    expect(page.get_by_role("button", name="Sip 快捷菜单")).to_be_visible()
    drag_text(page, page.locator("#quote-second"), QUOTE)
    page.keyboard.press("Alt+Enter")
    expect(page.locator(".main-tr")).to_contain_text("语境译文")
    page.get_by_text("侧栏追问").click()
    cdp = page.context.new_cdp_session(page)
    def target():
        return next((t for t in cdp.send("Target.getTargets")["targetInfos"] if t["url"].endswith("/sidepanel.html")), None)
    for _ in range(50):
        if target():
            break
        page.wait_for_timeout(100)
    assert target() and worker.evaluate("async()=> (await chrome.runtime.getContexts({contextTypes:['SIDE_PANEL']})).length===1")
    # Chromium 将侧栏作为独立调试目标，单独核对当前可见的选文和译文。
    import json
    session = cdp.send("Target.attachToTarget", {"targetId": target()["targetId"]})["sessionId"]
    results = []
    cdp.on("Target.receivedMessageFromTarget", lambda data: results.append(json.loads(data["message"])))
    for i in range(30):
        cdp.send("Target.sendMessageToTarget", {"sessionId":session, "message":json.dumps({
            "id":i+1, "method":"Runtime.evaluate", "params":{"returnByValue":True, "expression":
              """[document.querySelector('.ct-source')?.value,document.querySelector('.ct-answer')?.innerText]"""}})})
        page.wait_for_timeout(100)
        if any(r.get("result",{}).get("result",{}).get("value")==[QUOTE, "第二处引文的语境译文。"] for r in results):
            break
    else:
        raise AssertionError(results[-2:])
    cdp.send("Target.detachFromTarget", {"sessionId":session})
    print("PASS native Chrome SIDE_PANEL opened and received source and translation")


def check_panel(page, worker, fixture):
    set_settings(worker, fixture.origin, autoBilingualDomains=["127.0.0.1"])
    page.goto(fixture.origin + "/article")
    expect(page.locator("#para-one .sip-ext-tr")).to_be_visible()
    page.wait_for_timeout(350)
    before = len(fixture.bodies("/api/ext/translate"))
    page.keyboard.press("Alt+Shift+m")
    expect(page.locator("#original-link")).to_be_hidden()
    page.locator("#fixture-input").focus()
    page.keyboard.press("Alt+Shift+m")
    expect(page.locator("#original-link")).to_be_hidden()
    page.locator("#fixture-input").blur()
    page.keyboard.press("Alt+Shift+m")
    expect(page.locator("#original-link")).to_be_visible()
    assert len(fixture.bodies("/api/ext/translate")) == before, fixture.bodies("/api/ext/translate")
    print("PASS mode switch reused translations, input guard")
    worker.evaluate("""() => {
      globalThis.panelOpens=0;
      chrome.sidePanel.open=async()=>{panelOpens++};
      const before=fetch;
      globalThis.questions=[];
      globalThis.fetch=async(input, init)=>{
        if(new URL(input).pathname!='/api/ext/ai/ask')return before(input,init);
        questions.push(JSON.parse(init.body));
        return Response.json({ok:true, answer:"这里指的是清晰可查的记录。"});
      };
    }""")
    panel = page.context.new_page()
    panel.set_viewport_size({"width": 366, "height": 710})
    page.bring_to_front()
    panel.goto(worker.url.rsplit("/", 1)[0] + "/sidepanel.html")
    expect(panel.locator(".cb-page-title")).to_be_visible()
    page.evaluate("getSelection().removeAllRanges()")
    drag_text(page, page.locator("#quote-second"), QUOTE)
    page.keyboard.press("Alt+Enter")
    card = page.get_by_role("dialog", name="Sip 语境查词与高亮")
    expect(card.locator(".main-tr")).to_contain_text("语境译文")
    card.screenshot(path=evidence / "selection-043.png")
    card.get_by_text("侧栏追问").click()
    expect(card).to_have_count(0)
    assert worker.evaluate("panelOpens") == 1
    text = panel.locator('[data-t="text"]')
    expect(text).to_have_value(QUOTE)
    answer = panel.locator('[data-t="result"]')
    expect(answer).to_have_text("第二处引文的语境译文。")
    assert not worker.evaluate("questions.length")
    assert len(fixture.bodies("/api/ext/translate")) == before, fixture.bodies("/api/ext/translate")
    ask = panel.locator('[data-t="question"]')
    ask.fill("record 在这句话里是什么意思？")
    ask.press("Enter")
    expect(panel.locator(".ct-panel")).to_contain_text("清晰可查的记录")
    q, = worker.evaluate("questions")
    assert QUOTE in q["text"] and "语境译文" in q["text"] and "independent result" not in q["text"]
    panel.screenshot(path=evidence / "translate-panel.png")
    text.fill("A different example for translation.")
    expect(answer).to_be_hidden()
    expect(panel.locator(".ct-panel")).not_to_contain_text("清晰可查的记录")
    text.press("Control+Enter")
    expect(answer).to_have_text("合成段落译文。")
    panel.locator('[data-t="target"]').select_option("en")
    expect(panel.locator('[data-t="translate"]')).to_have_text("重译")
    assert fixture.bodies("/api/ext/translate")[-1]["target"] == "en"
    panel.locator("[data-tab=guide]").click()
    panel.locator("[data-tab=translate]").click()
    expect(text).to_have_value("A different example for translation.")
    panel.set_viewport_size({"width": 292, "height": 610})
    panel.emulate_media(color_scheme="dark")
    panel.wait_for_timeout(220)
    panel.screenshot(path=evidence / "translate-panel-dark.png")
    assert panel.evaluate("document.querySelector('.cb-body').scrollWidth<=innerWidth")
    page.bring_to_front()
    page.keyboard.press("Alt+Shift+l")
    expect(text).to_have_value(QUOTE)
    worker.evaluate("""() => {
      const prev=fetch;
      globalThis.fetch=async (input, init)=>{
        if(new URL(input).pathname==="/api/ext/translate" && JSON.parse(init.body).texts[0]==="Older sample"){
          await new Promise(resolve => globalThis.releaseOld=resolve);
          return Response.json({ok:true,translations:["过时的回答"]});
        }
        return prev(input,init);
      };
    }""")
    text.fill("Older sample")
    text.press("Control+Enter")
    expect(panel.locator('[data-t="translate"]')).to_have_text("翻译中…")
    text.fill("Current sample")
    text.press("Control+Enter")
    expect(answer).to_have_text("合成段落译文。")
    worker.evaluate("() => releaseOld()")
    page.wait_for_timeout(200)
    expect(answer).to_have_text("合成段落译文。")
    panel.close()
    print("PASS selection handoff, context scope, explicit follow-up, edit/retranslate, tab restore, narrow dark panel")


def check_toolbar(page, worker, fixture):
    set_settings(worker, fixture.origin, selectionTrigger="button")
    worker.evaluate("""() => {
      chrome.sidePanel.open=async()=>{throw Error("no native panel")};
      const prev=fetch;
      globalThis.spoken=[];
      globalThis.fetch=async(input,init)=>{
        const path=new URL(input).pathname;
        if(path.endsWith("/voice/models"))return Response.json({ok:true,tts:{supported:true,models:[{id:"melo", installed:true}]}});
        if(path.endsWith("/voice/speak")){
          spoken.push(JSON.parse(init.body).text);
          return Response.json({ok:false,error:"未播放模拟语音"});
        }
        return prev(input,init);
      };
    }""")
    page.goto(fixture.origin + "/article")
    expect(page.get_by_role("button", name="Sip 快捷菜单")).to_be_visible()
    count = len(fixture.bodies("/api/ext/lookup"))
    drag_text(page, page.locator("#quote-second"), QUOTE)
    tools = page.locator(".selection-tools")
    expect(tools).to_be_visible()
    tools.screenshot(path=evidence / "selection-tools.png")
    tools.get_by_text("朗读").click()
    def spoke(n):
        for _ in range(30):
            if worker.evaluate("spoken.length") >= n:
                break
            page.wait_for_timeout(100)
        assert worker.evaluate("spoken") == [QUOTE] * n
    spoke(1)
    page.keyboard.press("Alt+Shift+r")
    page.keyboard.press("Alt+Shift+r")
    spoke(2)
    page.keyboard.press("Alt+Shift+r")
    assert count == len(fixture.bodies("/api/ext/lookup"))
    page.keyboard.press("Alt+Shift+l")
    expect(page.locator("#sip-ext-companion-drawer-host")).to_have_count(1)
    page.wait_for_timeout(400)
    page.screenshot(path=evidence / "translate-drawer.png")
    tree = page.context.new_cdp_session(page).send("Accessibility.getFullAXTree")["nodes"]
    assert any(node.get("name",{}).get("value")=="待译原文" and node.get("value",{}).get("value")==QUOTE for node in tree)
    print("PASS speaker without lookup, stop/restart, closed-shadow translation drawer")


def check_captions(page, worker, fixture):
    set_settings(worker, fixture.origin, smartMergeCaptions=False, captionMode="original", captionHoverPause=True)
    page.route("https://www.youtube.com/**", lambda route: route.fulfill(content_type="text/html",
        body="""<style>body{margin:0;background:#20252a} #movie_player{width:100%;height:100vh}
        video{width:100%;height:100%}</style><div id="movie_player"><video muted class="html5-main-video"></video></div>
        <script>const v=document.querySelector('video'), c=document.createElement('canvas');
        c.width=720;c.height=400;const x=c.getContext('2d');setInterval(()=>{x.fillStyle='#313f46';x.fillRect(0,0,720,400)},50);
        v.srcObject=c.captureStream(20);v.play()</script>"""))
    page.set_viewport_size({"width": 590, "height": 355})
    page.goto("https://www.youtube.com/watch?v=study123456")
    page.wait_for_function("!document.querySelector('video').paused")
    page.wait_for_selector("#sip-ext-yt-overlay", state="attached")
    page.wait_for_timeout(350)
    before = len(fixture.bodies("/api/ext/translate"))
    page.evaluate("""() => window.postMessage({source:'sip-yt-hook',type:'TIMEDTEXT',body:JSON.stringify({
      events:[{tStartMs:0,dDurationMs:90000,segs:[{utf8:"Remember the question."}]}]})},'*')""")
    en, zh = page.locator(".sip-yt-en"), page.locator(".sip-yt-zh")
    expect(en).to_be_visible()
    expect(zh).to_have_count(0)
    page.wait_for_timeout(260)
    assert len(fixture.bodies("/api/ext/translate")) == before, fixture.bodies("/api/ext/translate")
    popup = page.context.new_page()
    popup.set_viewport_size({"width": 348, "height": 680})
    page.bring_to_front()
    popup.goto(worker.url.rsplit("/", 1)[0] + "/popup.html")
    popup.locator("#captions summary").click()
    popup.locator("#caption-bilingual").click()
    expect(zh).to_be_visible()
    popup.locator("#caption-first").click()
    expect(page.locator(".sip-yt-box > :first-child")).to_have_class("sip-yt-zh")
    popup.locator(".wrap").screenshot(path=evidence / "captions-popup.png")
    popup.locator("#caption-translated").click()
    expect(en).to_have_count(0)
    expect(zh).to_be_visible()
    popup.locator("#caption-bilingual").click()
    expect(en).to_be_visible()
    popup.close()
    page.bring_to_front()
    page.keyboard.press("Alt+c")
    expect(zh).to_be_hidden()
    page.keyboard.press("Alt+c")
    expect(zh).to_be_visible()
    page.mouse.move(8, 8)
    page.evaluate("v.play()")
    en.hover()
    page.wait_for_timeout(220)
    assert page.evaluate("!v.paused")
    page.wait_for_function("v.paused")
    page.wait_for_timeout(180)
    page.screenshot(path=evidence / "captions-043.png")
    page.mouse.move(8, 8)
    page.wait_for_function("!v.paused")
    page.evaluate("v.pause()")
    en.hover()
    page.wait_for_timeout(630)
    page.mouse.move(8, 8)
    assert page.evaluate("v.paused")
    en.hover()
    page.get_by_text("更多", exact=True).click()
    expect(page.get_by_text("本机转写", exact=True)).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    print("PASS original mode no requests, bilingual reorder, translation only, toggle, hover pause and manual pause")


if __name__ == "__main__":
    with fixture_server() as f, TemporaryDirectory() as profile, sync_playwright() as pw:
        ctx, sw = launch(pw, profile, f)
        try:
            check_native(ctx.pages[0], sw, f)
        finally:
            ctx.close()
    with fixture_server() as f, TemporaryDirectory() as profile, sync_playwright() as pw:
        ctx, sw = launch(pw, profile, f)
        try:
            check_panel(ctx.pages[0], sw, f)
            check_toolbar(ctx.pages[0], sw, f)
            check_captions(ctx.pages[0], sw, f)
        except Exception:
            for index, tab in enumerate(ctx.pages):
                tab.screenshot(path=evidence / ("interaction-failure-%d.png" % index))
            raise
        finally:
            ctx.close()
