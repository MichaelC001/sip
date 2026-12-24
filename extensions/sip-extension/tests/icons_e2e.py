"""
[INPUT]: 构建出的 Chrome MV3 包、reading_e2e 的本地样文与独立配置。
[OUTPUT]: 检查扩展管理页、弹窗图源、贴边入口的拖动、键盘与小窗边界。
[POS]: 在真实 Chromium 读安装后的图标。临时用户目录与本机扩展隔离。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
import os

from playwright.sync_api import expect, sync_playwright
from reading_e2e import fixture_server, set_settings


def check_popup(page, base, scale, evidence):
    page.goto(f"{base}/popup.html")
    mark = page.locator(".brand img")
    expect(mark).to_be_visible()
    mark.evaluate("el => el.decode()")
    source = urlsplit(mark.evaluate("el => el.currentSrc")).path
    size = int(Path(source).stem)
    assert size == {1: 24, 1.25: 32, 1.5: 40, 1.75: 48, 2: 48}[scale], source
    box = mark.bounding_box()
    assert box and box["height"] == box["width"] == 24
    assert mark.evaluate("el => getComputedStyle(el).borderRadius") == "0px"
    page.locator(".header").screenshot(path=evidence / f"popup-{scale}.png")
    print(f"PASS {scale}x popup {source}", flush=True)


def check_pill(page, fixture, evidence):
    page.goto(fixture.origin + "/article")
    handle = page.get_by_role("button", name="Sip 快捷菜单")
    menu = page.get_by_role("menu", name="Sip 快捷控制")
    expect(handle.locator("svg")).to_be_visible()
    for mode in ("light", "dark"):
        page.emulate_media(color_scheme=mode, reduced_motion="reduce")
        handle.screenshot(path=evidence / f"handle-{mode}.png")

    for edge, y in (("high", 0), ("low", 405)):
        box = handle.bounding_box()
        x = box["x"] + box["width"] / 2
        page.mouse.move(x, box["y"] + box["height"] / 2)
        page.mouse.down()
        page.mouse.move(x, y, steps=10)
        page.mouse.up()
        expect(menu).not_to_be_visible()
        handle.focus()
        page.keyboard.press("Enter")
        expect(menu).to_be_visible()
        expect(menu.get_by_role("button", name="原文", exact=True)).to_be_focused()
        for target in (handle, menu):
            rect = target.bounding_box()
            assert rect["x"] >= -0.5 and rect["x"] + rect["width"] <= 320.5, rect
            assert rect["y"] >= -0.5 and rect["y"] + rect["height"] <= 406.5, rect
        page.screenshot(path=evidence / f"edge-{edge}.png")
        page.keyboard.press("Escape")
        expect(menu).not_to_be_visible()
        expect(handle).to_be_focused()
    handle.click()
    expect(menu).to_be_visible()
    menu.get_by_role("button", name="双语", exact=True).click()
    expect(handle.locator(".mark.on")).to_be_visible()
    handle.screenshot(path=evidence / "handle-active.png")
    print("PASS compact popup, edge placement, drag, keyboard, focus and active indicator")


def run(extension, evidence):
    manifest = json.loads((extension / "manifest.json").read_text())
    evidence.mkdir(parents=True, exist_ok=True)
    with fixture_server() as fixture, sync_playwright() as pw:
        for scale in (1, 1.25, 1.5, 1.75, 2):
            with TemporaryDirectory(prefix="sip-icons-") as profile:
                context = pw.chromium.launch_persistent_context(
                    profile, channel="chromium", headless=True, locale="zh-CN",
                    viewport={"width": 880, "height": 660}, device_scale_factor=scale,
                    ignore_default_args=["--disable-extensions"],
                    args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}",
                          f"--proxy-server={fixture.origin}", "--proxy-bypass-list=<-loopback>",
                          "--disable-background-networking", "--disable-sync", "--no-first-run"],
                )
                context.set_default_timeout(7000)
                page = context.pages[0]
                try:
                    worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker")
                    set_settings(worker, fixture.origin)
                    ext_id = urlsplit(worker.url).netloc
                    meta = worker.evaluate("() => chrome.runtime.getManifest()")
                    assert meta["version"] == manifest["version"]
                    size = int(16 * scale)
                    assert meta["action"]["default_icon"][str(size)] == f"icon/{size}.png"
                    if scale == 1:
                        page.goto(f"chrome://extensions/?id={ext_id}")
                        detail = page.locator("extensions-detail-view")
                        expect(detail).to_contain_text(manifest["name"])
                        mark = detail.locator("img#icon")
                        expect(mark).to_be_visible()
                        assert mark.evaluate("el => el.naturalWidth") >= 24
                        page.screenshot(path=evidence / "detail.png")
                    check_popup(page, f"chrome-extension://{ext_id}", scale, evidence)
                    if scale == 1:
                        page.set_viewport_size({"width": 320, "height": 406})
                        check_pill(page, fixture, evidence)
                except Exception:
                    page.screenshot(path=evidence / "failure.png")
                    raise
                finally:
                    context.close()


if __name__ == "__main__":
    folder = Path(__file__).resolve().parents[1] / ".output/chrome-mv3"
    run(folder, Path(os.environ.get("SIP_EXT_EVIDENCE", folder.parent / "icon-evidence")))
