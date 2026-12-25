"""
[INPUT]: 已构建的 Chrome 扩展与三个合成站点。
[OUTPUT]: 核对屏幕字幕、转写、换集、译文补齐和时间轴定位。
[POS]: 复用剪藏测试的独立 Chromium 配置与回环翻译服务。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
from tempfile import TemporaryDirectory
from playwright.sync_api import expect, sync_playwright
from clip_desk_e2e import launch, evidence
from reading_e2e import fixture_server

style = "<meta charset=utf-8><style>body{background:#333}main{width:800px;height:500px}</style>"
overlay = "#sip-ext-yt-overlay"


def check(page):
    def open_site(url, html):
        page.route(url, lambda r: r.fulfill(content_type="text/html", body=style+html))
        page.goto(url)
    open_site("https://www.youtube.com/watch?v=test", """
        <main id="movie_player"><video class="html5-main-video"></video>
        <div class="ytp-caption-segment">A café in Paris.</div></main>
        <div target-id="transcript"><transcript-segment-view-model>
        <span class="ytwTranscriptSegmentViewModelTimestamp">0:05</span>
        <span role="text" class="ytAttributedStringHost">A transcript.</span>
        </transcript-segment-view-model></div>""")
    expect(page.locator(".sip-yt-word").nth(1)).to_have_text("café")
    expect(page.locator(".sip-yt-zh")).to_be_visible()
    page.route("**/api/timedtext?*", lambda r: r.fulfill(content_type="application/json",
        json={"events":[{"tStartMs":0,"segs":[{"utf8":"Secondary translation"}]}]}))
    page.evaluate("fetch('/api/timedtext?lang=en&tlang=zh-Hans').then(r=>r.text())")
    page.wait_for_timeout(250)
    page.keyboard.press("t")
    expect(page.locator(".cue-row.active")).to_contain_text("Paris")
    page.evaluate("""() => {document.querySelector('video').currentTime=6;
      document.querySelector('.ytp-caption-segment').textContent='A new cue.'}""")
    expect(page.locator(".cue-row")).to_have_count(2)
    expect(page.locator(".cue-row.active .zh")).to_be_visible()
    page.locator("[data-act=import]").click()
    expect(page.locator(".time")).to_have_text("00:05")
    expect(page.locator(".sip-yt-en")).to_have_text("A transcript.")
    print("PASS live timeline, café, translation, transcript import")

    open_site("https://www.bilibili.com/video/BVexample",'<main class="bpx-player-video-area"><video></video></main>')
    page.wait_for_selector(overlay, state="attached")
    page.evaluate("""() => window.postMessage({source:'sip-yt-hook',type:'BILI_SUBTITLE',body:JSON.stringify({
        body:Array.from({length:48},(_,i)=>({from:i*5,to:i*5+4,content:'Test row number '+i+'.'}))})},'*')""")
    expect(page.locator(".sip-yt-en")).to_be_visible()
    page.keyboard.press("t")
    page.locator(".cue-row .time").nth(24).click()
    expect(page.locator(".cue-row.active .time")).to_have_text("02:00")
    expect(page.locator(".cue-row.active .zh")).to_be_visible()
    expect(page.locator(".cue-row.active")).to_be_in_viewport()
    assert page.locator(".list").evaluate("el=>el.scrollTop") > 200
    page.locator(".search").fill("row")
    page.evaluate("document.querySelector('video').currentTime=171")
    expect(page.locator(".cue-row.active .zh")).to_be_visible()
    expect(page.locator(".search")).to_be_focused()
    page.locator("[data-act=jump-active]").click()
    expect(page.locator(".cue-row.active")).to_be_in_viewport()
    page.screenshot(path=evidence/"timeline.png")
    print("PASS Bilibili seek, translation, focus and follow")

    open_site("https://www.netflix.com/title/123",'<video></video>')
    page.wait_for_timeout(900)
    expect(page.locator(overlay)).to_have_count(0)
    page.evaluate("""document.body.insertAdjacentHTML('beforeend',
      '<main data-uia="nf-player-wrapper"><video></video><div class="player-timedtext-text-container">Trailer text.</div></main>')""")
    expect(page.locator(".sip-yt-en")).to_have_text("Trailer text.")
    page.evaluate("""() => {history.pushState({},'','/watch/456');
        document.querySelector('main').innerHTML='<video></video>'}""")
    page.wait_for_selector(overlay,state="attached")
    page.evaluate("""window.postMessage({source:'sip-yt-hook',type:'NETFLIX_SUBTITLE',
        body:'<tt ttp:tickRate="10000000"><p end="50000000t" begin="0t">New show.</p></tt>'},'*')""")
    expect(page.locator(".sip-yt-en")).to_have_text("New show.")
    page.keyboard.press("t")
    expect(page.locator(".cue-row")).to_have_count(1)
    page.evaluate("history.pushState({},'','/watch/457')")
    expect(page.locator(".cue-row")).to_have_count(0)
    expect(page.locator(".sip-yt-en")).to_have_count(0)
    print("PASS Netflix modal, TTML, replacement player, episode navigation")


if __name__ == "__main__":
    with fixture_server() as f, TemporaryDirectory() as profile, sync_playwright() as pw:
        ctx, sw = launch(pw, profile, f)
        try:
            check(ctx.pages[0])
        except Exception:
            ctx.pages[0].screenshot(path=evidence/"video-failure.png")
            raise
        finally:
            ctx.close()
