"""
[INPUT]: Chromium 扩展、独立回环翻译服务、合成阅读页和播放器。
[OUTPUT]: 验证按语言启动、站点排除、录制与实际按键、拖动和复位。
[POS]: 复用互动和剪藏测试的隔离配置。保留弹窗截图。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
from tempfile import TemporaryDirectory
from playwright.sync_api import expect, sync_playwright
from clip_desk_e2e import launch, evidence
from reading_e2e import fixture_server, drag_text, QUOTE
from interaction_e2e import check_captions


def options(page, sw):
    popup = page.context.new_page()
    popup.set_viewport_size({"width":348,"height":600})
    page.bring_to_front()
    popup.goto(sw.url.rsplit("/",1)[0]+"/popup.html")
    expect(popup.locator("#shortcuts")).to_be_visible()
    return popup


def storage(sw):
    return sw.evaluate("async()=> (await chrome.storage.local.get('sip_ext_settings_v1')).sip_ext_settings_v1")


def preferences(page, sw, f):
    page.goto(f.origin+"/article")
    popup = options(page, sw)
    popup.locator("#shortcuts").click()
    button = popup.locator("#key-selection")
    button.click()
    button.press("Alt+Shift+l")
    expect(popup.locator(".pref-status")).to_contain_text("侧栏翻译")
    button.press("Escape")
    expect(button).to_contain_text("Enter")
    button.click()
    button.press("Backspace")
    expect(button).to_have_text("未设置")
    button.click()
    button.press("Alt+j")
    expect(button).to_contain_text("J")
    expect(popup.locator(".foot")).to_be_hidden()
    popup.locator("#key-translate").click()
    popup.locator("#key-translate").press("Alt+Shift+g")
    expect(popup.locator("#key-translate")).to_contain_text("G")
    popup.locator(".pref-sheet").screenshot(path=evidence/"shortcuts.png")
    popup.locator("#pref-back").click()
    expect(popup.locator(".foot")).to_contain_text("J")
    popup.close()
    page.bring_to_front()
    page.reload()
    expect(page.get_by_role("button",name="Sip 快捷菜单")).to_be_visible()
    drag_text(page,page.locator("#quote-second"),QUOTE)
    page.keyboard.press("Alt+Enter")
    page.wait_for_timeout(180)
    expect(page.locator(".main-tr")).to_have_count(0)
    page.keyboard.press("Alt+j")
    expect(page.locator(".main-tr")).to_contain_text("语境译文")
    page.keyboard.press("Escape")
    page.locator("#fixture-input").focus()
    page.keyboard.press("Alt+Shift+g")
    page.wait_for_timeout(200)
    expect(page.locator(".sip-ext-tr")).to_have_count(0)
    page.locator("#fixture-input").blur()
    page.keyboard.press("Alt+Shift+g")
    expect(page.locator("#para-one .sip-ext-tr")).to_be_visible()
    page.keyboard.press("Alt+Shift+g")
    expect(page.locator(".sip-ext-tr")).to_have_count(0)
    popup = options(page, sw)
    popup.locator("#shortcuts").click()
    popup.locator("#pref-reset").click()
    expect(popup.locator("#key-selection")).to_contain_text("Enter")
    assert not storage(sw)["shortcuts"]
    popup.close()
    print("PASS recording conflict, cancel, delete, reload, custom page and selection, input guard, reset")

    fr = "La lecture est une excellente façon de comprendre le monde et de partager nos connaissances."
    zh = "这是本来就写好的中文段落，不应当再次翻译。"
    page.route("https://lecture.example/**",lambda route:route.fulfill(content_type="text/html",
        body=f'<meta charset="utf-8"><article><p id="fr">{fr}</p><p id="zh">{zh}</p></article>'))
    page.goto("https://lecture.example/1")
    expect(page.get_by_role("button",name="Sip 快捷菜单")).to_be_visible()
    popup = options(page, sw)
    popup.locator("#translation summary").click()
    popup.locator("#auto-languages").click()
    expect(popup.locator('[data-lang="fr"] small')).to_have_text("本页")
    for code in ("fr","en","ja"):
        chip = popup.locator('[data-lang="'+code+'"]')
        chip.click()
        expect(chip).to_have_attribute("aria-pressed","true")
    expect(page.locator("#fr[data-sip-ready] .sip-ext-tr")).to_be_visible()
    expect(page.locator("#zh .sip-ext-tr")).to_have_count(0)
    assert not any(zh in r["texts"] for r in f.bodies("/api/ext/translate"))
    popup.locator(".pref-sheet").screenshot(path=evidence/"languages.png")
    popup.emulate_media(color_scheme="dark")
    popup.locator(".pref-sheet").screenshot(path=evidence/"languages-dark.png")
    popup.locator("#never-auto").click()
    expect(page.locator(".sip-ext-tr")).to_have_count(0)
    page.reload()
    expect(page.get_by_role("button",name="Sip 快捷菜单")).to_be_visible()
    page.wait_for_timeout(300)
    expect(page.locator(".sip-ext-tr")).to_have_count(0)
    popup.locator("#never-auto").click()
    expect(page.locator("#fr[data-sip-ready] .sip-ext-tr")).to_be_visible()
    popup.locator("#pref-back").click()
    popup.locator("#target-lang").select_option("de")
    expect(page.locator("#zh[data-sip-ready] .sip-ext-tr")).to_be_visible()
    assert any(r["target"]=="de" and fr in r["texts"] for r in f.bodies("/api/ext/translate"))
    popup.locator(".wrap").screenshot(path=evidence/"translation-044.png")
    popup.locator("#target-lang").select_option("fr")
    expect(page.locator(".sip-ext-tr")).to_have_count(0)
    popup.close()
    page.reload()
    expect(page.get_by_role("button",name="Sip 快捷菜单")).to_be_visible()
    page.wait_for_timeout(250)
    expect(page.locator(".sip-ext-tr")).to_have_count(0)
    print("PASS local detection, multi-select, site exception, target skip, retarget, reload")


def drag_captions(page, sw, f):
    check_captions(page,sw,f)
    page.get_by_text("收起",exact=True).click()
    box = page.locator("#sip-ext-yt-overlay")
    def move(x,y):
        point = page.locator(".sip-yt-word").first.bounding_box()
        page.mouse.move(point["x"]+6,point["y"]+6)
        page.mouse.down()
        page.mouse.move(x,y,steps=12)
        page.mouse.up()
        page.wait_for_timeout(220)
    original = box.bounding_box()
    move(4, 4)
    moved = box.bounding_box()
    assert moved["x"] < original["x"]-40 and moved["y"] < 12, (original,moved)
    expect(page.get_by_role("dialog",name="Sip 语境查词与高亮")).to_have_count(0)
    assert storage(sw)["captionPosition"]["y"] < .25
    page.set_viewport_size({"width":358,"height":263})
    page.wait_for_timeout(120)
    move(355,260)
    moved = box.bounding_box()
    assert moved["x"]>=0 and moved["y"]>=0 and moved["x"]+moved["width"]<=359 and moved["y"]+moved["height"]<=264
    page.set_viewport_size({"width":800,"height":450})
    page.wait_for_timeout(150)
    page.screenshot(path=evidence/"dragged.png")
    page.get_by_text("更多",exact=True).click()
    page.get_by_text("位置复位",exact=True).click()
    page.wait_for_timeout(180)
    assert storage(sw)["captionPosition"] is None
    b=box.bounding_box()
    assert abs(b["x"]+b["width"]/2-400)<2
    popup=options(page,sw)
    popup.locator("#translation summary").click()
    popup.locator("#target-lang").select_option("ja")
    expect(page.locator(".sip-yt-zh")).to_be_visible()
    page.wait_for_timeout(300)
    assert any(r["target"]=="ja" and "Remember the question." in r["texts"] for r in f.bodies("/api/ext/translate"))
    popup.close()
    print("PASS drag from word, bounds, resize, reset, video target change")


if __name__=="__main__":
    with fixture_server() as f, TemporaryDirectory() as profile, sync_playwright() as pw:
        ctx, sw = launch(pw,profile,f)
        try:
            preferences(ctx.pages[0],sw,f)
            drag_captions(ctx.pages[0],sw,f)
        except Exception:
            for i,tab in enumerate(ctx.pages):
                tab.screenshot(path=evidence/f"preferences-fail-{i}.png")
            raise
        finally:
            ctx.close()
