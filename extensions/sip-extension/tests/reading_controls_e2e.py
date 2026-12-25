"""
[INPUT]: Chromium 加载的 MV3 扩展、测试网页与本地回环服务。
[OUTPUT]: 验证默认静默、显式翻译、贴边显示、暂停和恢复。
[POS]: 用真实键鼠和请求记录验证网页工具。测试不访问日用服务。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
import os

from playwright.sync_api import expect, sync_playwright
from reading_e2e import QUOTE, drag_text, fixture_server, set_settings


def check(page, worker, fixture, evidence):
    set_settings(worker, fixture.origin, showFloatingPill=True)
    page.goto(fixture.origin + "/article")
    handle = page.get_by_role("button", name="Sip 快捷菜单")
    expect(handle).to_be_visible()
    quote = page.locator("#quote-second")
    card = page.get_by_role("dialog", name="Sip 语境查词与高亮")
    host = page.locator("#sip-ext-popover-host")
    def count():
        return len(fixture.bodies("/api/ext/lookup"))
    def quiet(n):
        page.wait_for_timeout(360)
        assert count() == n, "普通选文意外发出翻译请求"
        expect(host).to_have_count(0)

    page.evaluate("getSelection().removeAllRanges()")
    drag_text(page, quote, QUOTE)
    quiet(0)
    page.keyboard.press("Alt+Enter")
    expect(card.get_by_role("button", name="高亮保存")).to_be_enabled()
    assert count() == 1
    assert "system-ui" in card.evaluate("el=>getComputedStyle(el).fontFamily")
    card.screenshot(path=evidence / "translation.png")
    page.emulate_media(color_scheme="dark")
    card.screenshot(path=evidence / "translation-dark.png")
    page.emulate_media(color_scheme="light")
    page.keyboard.press("Escape")
    box = quote.evaluate("el => el.getClientRects()[0].toJSON()")
    page.mouse.dblclick(box["x"] + 30, box["y"] + 8)
    assert page.evaluate("getSelection().toString().trim()")
    quiet(1)
    page.get_by_role("textbox", name="Reading note field").focus()
    page.keyboard.press("Alt+Enter")
    quiet(1)
    print("PASS silent mouse selection, double click, manual translation, form isolation")

    popup = page.context.new_page()
    popup.set_viewport_size({"width": 348, "height": 620})
    base = "chrome-extension://" + urlsplit(worker.url).netloc
    def tools():
        page.bring_to_front()
        popup.goto(base + "/popup.html")
        expect(popup.locator(".site-host")).to_have_text("127.0.0.1")
        popup.locator("#web-tools summary").click()
    tools()
    popup.locator(".wrap").screenshot(path=evidence / "web-tools.png")
    popup.emulate_media(color_scheme="dark")
    popup.locator(".wrap").screenshot(path=evidence / "web-tools-dark.png")
    popup.emulate_media(color_scheme="light")
    session = popup.context.new_cdp_session(popup)
    session.send("DOM.enable")
    session.send("CSS.enable")
    doc = session.send("DOM.getDocument")["root"]["nodeId"]
    for selector in (".brand-title", "#trigger-shortcut", ".trigger-hint"):
        node = session.send("DOM.querySelector", {"nodeId": doc, "selector": selector})
        fonts = session.send("CSS.getPlatformFontsForNode", node)["fonts"]
        assert fonts and not any(font["isCustomFont"] for font in fonts)
        print(selector, [font["familyName"] for font in fonts])
    session.detach()
    def choose(mode):
        option = popup.locator(f'[data-trigger="{mode}"]')
        option.click()
        expect(option).to_have_attribute("aria-pressed", "true")
    choose("button")
    page.reload()
    expect(handle).to_be_visible()
    page.evaluate("getSelection().removeAllRanges()")
    drag_text(page, quote, QUOTE)
    trigger = host.locator(".pill")
    expect(trigger).to_be_visible()
    assert count() == 1
    page.keyboard.press("Escape")
    quiet(1)
    page.evaluate("getSelection().removeAllRanges()")
    drag_text(page, quote, QUOTE)
    trigger.click()
    expect(card.get_by_role("button", name="高亮保存")).to_be_enabled()
    assert count() == 2
    page.keyboard.press("Escape")
    choose("auto")
    page.evaluate("getSelection().removeAllRanges()")
    drag_text(page, quote, QUOTE)
    expect(card.get_by_role("button", name="高亮保存")).to_be_enabled()
    assert count() == 3
    page.keyboard.press("Escape")
    choose("shortcut")
    page.evaluate("getSelection().removeAllRanges()")
    drag_text(page, quote, QUOTE)
    quiet(3)
    print("PASS button mode, cancellation, automatic opt-in and live change")

    handle.click(button="right")
    menu = page.get_by_role("menu", name="悬浮球显示设置")
    expect(menu).to_be_visible()
    expect(menu.locator("[data-display=always]")).to_be_focused()
    page.keyboard.press("ArrowDown")
    expect(menu.locator("[data-display=edge]")).to_be_focused()
    page.keyboard.press("Escape")
    expect(menu).to_have_count(0)
    expect(handle).to_be_focused()
    handle.click(button="right")
    menu.screenshot(path=evidence / "visibility.png")
    page.emulate_media(color_scheme="dark")
    menu.screenshot(path=evidence / "visibility-dark.png")
    menu.locator("[data-display=edge]").click()
    page.mouse.move(150, 120)
    expect(handle).to_have_attribute("data-display", "edge")
    page.wait_for_timeout(300)
    assert handle.bounding_box()["x"] >= page.viewport_size["width"] - 14
    page.mouse.move(page.viewport_size["width"] - 5, handle.bounding_box()["y"] + 12)
    page.wait_for_timeout(300)
    assert handle.bounding_box()["x"] < page.viewport_size["width"] - 30
    handle.click(button="right")
    menu.locator("[data-hide=hour]").click()
    expect(handle).to_have_count(0)
    page.reload()
    tools()
    expect(popup.locator("#resume-pill")).to_be_visible()
    expect(handle).to_have_count(0)
    popup.locator("#resume-pill").click()
    expect(handle).to_have_attribute("data-display", "edge")
    handle.focus()
    page.keyboard.press("Shift+F10")
    expect(menu).to_be_visible()
    menu.locator("[data-display=always]").click()
    expect(handle).to_have_attribute("data-display", "always")
    handle.click(button="right")
    menu.locator("[data-hide=page]").click()
    expect(handle).to_have_count(0)
    page.reload()
    expect(handle).to_be_visible()
    handle.click(button="right")
    menu.locator("[data-hide=hour]").click()
    expect(handle).to_have_count(0)
    # 缩短本次暂停，验证重新进入的页面会在到期时恢复。
    worker.evaluate("""async () => {
        const key = "sip_ext_settings_v1";
        const state = (await chrome.storage.local.get(key))[key];
        const remaining = state.pillPausedUntil - Date.now();
        if (remaining < 3500000 || remaining > 3600000) throw Error("暂停时长错误");
        await chrome.storage.local.set({[key]: {...state, pillPausedUntil: Date.now() + 1400}});
    }""")
    page.reload()
    expect(page.locator("#quote-second")).to_be_visible()
    expect(handle).to_have_count(0)
    expect(handle).to_be_visible()
    print("PASS right click, edge reveal, snooze expiry, restore, keyboard menu and page hide")


if __name__ == "__main__":
    extension = Path(".output/chrome-mv3").resolve()
    evidence = Path(os.environ.get("SIP_EXT_EVIDENCE", ".output/controls"))
    evidence.mkdir(parents=True, exist_ok=True)
    with fixture_server() as fixture, TemporaryDirectory() as profile, sync_playwright() as pw:
        context = pw.chromium.launch_persistent_context(
            profile, channel="chromium", headless=True, locale="zh-CN",
            viewport={"width": 850, "height": 650},
            ignore_default_args=["--disable-extensions"],
            args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}",
                  f"--proxy-server={fixture.origin}", "--proxy-bypass-list=<-loopback>",
                  "--disable-background-networking", "--disable-sync", "--no-first-run"])
        context.set_default_timeout(5000)
        try:
            worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker")
            check(context.pages[0], worker, fixture, evidence)
        finally:
            context.close()
