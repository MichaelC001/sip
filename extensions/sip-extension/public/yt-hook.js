/**
 * [INPUT]: 浏览器页面中的播放器字幕响应。
 * [OUTPUT]: 通过 postMessage 提供字幕轨道、格式和正文。跳过音视频分片和 YouTube 机翻轨。
 * [POS]: 由早期内容脚本注入页面上下文。字幕解析留在隔离内容脚本。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
(() => {
  if (window.__SIP_YT_HOOK_INSTALLED__) return;
  window.__SIP_YT_HOOK_INSTALLED__ = true;

  function classify(raw, mime) {
    const { hostname, pathname, searchParams } = new URL(raw, location.href);
    if (pathname === "/api/timedtext" && !searchParams.has("tlang") && /(^|\.)youtube\.com$/.test(hostname)) return "TIMEDTEXT";
    if (/(^|\.)hdslb\.com$/.test(hostname) && /subtitle/.test(hostname + pathname)) return "BILI_SUBTITLE";
    if (/(^|\.)nflxvideo\.net$/.test(hostname) && /^(text\/|application\/(ttml|xml|vtt))/i.test(mime))
      return "NETFLIX_SUBTITLE";
  }

  function emitMessage(type, url, body, page) {
    if (!type || !body || body.length > 4000000 || page !== location.pathname + location.search) return;
    const videoId = new URL(url,location.href).searchParams.get("v");
    window.postMessage({source:"sip-yt-hook", type, videoId, body, page}, location.origin);
  }

  function extractVideoIdFromUrl(u) {
    try {
      const parsed = new URL(u || location.href, location.origin);
      return parsed.searchParams.get("v") || "";
    } catch {
      return "";
    }
  }

  function emitPlayerTracks() {
    const host = location.hostname || "";
    if (host.includes("youtube.com")) {
      try {
        const player = document.getElementById("movie_player");
        const resp =
          (player && typeof player.getPlayerResponse === "function" && player.getPlayerResponse()) ||
          window.ytInitialPlayerResponse ||
          null;
        const tracks =
          resp?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
        const videoId =
          resp?.videoDetails?.videoId || extractVideoIdFromUrl(location.href);
        window.postMessage(
          {
            source: "sip-yt-hook",
            type: "TRACKS",
            videoId,
            tracks: Array.isArray(tracks)
              ? tracks.map((t) => ({
                  baseUrl: t?.baseUrl || "",
                  languageCode: t?.languageCode || "",
                  kind: t?.kind || "",
                  name: t?.name?.simpleText || "",
                }))
              : [],
          },
          "*",
        );
      } catch {
        // Ignore player access errors
      }
    }
  }

  const origFetch = window.fetch;
  if (origFetch) window.fetch = function (...args) {
    const url = String(args[0]?.url ?? args[0]);
    const page = location.pathname + location.search;
    const request = origFetch.apply(this,args);
    if (/timedtext|subtitle|nflxvideo/.test(url)) request.then(async response => {
      if (!response.ok || Number(response.headers.get("content-length")) > 4000000) return;
      const type = classify(url,response.headers.get("content-type"));
      if (type) emitMessage(type,url,await response.clone().text(),page);
    }).catch(() => {});
    return request;
  };

  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  const urls = new WeakMap();
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    urls.set(this,String(url));
    return origOpen.call(this,method,url,...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    const url = urls.get(this);
    const page = location.pathname + location.search;
    if (/timedtext|subtitle|nflxvideo/.test(url)) this.addEventListener("loadend", () => {
      if (this.status !== 200 || (this.responseType && this.responseType !== "text")) return;
      const type = classify(url,this.getResponseHeader("content-type"));
      if (type) emitMessage(type,url,this.responseText,page);
    },{once:true});
    return origSend.apply(this,args);
  };

  window.addEventListener("message", (ev) => {
    if (ev.source !== window) return;
    if (ev.data?.source === "sip-yt-content" && ev.data?.type === "REQUEST_PLAYER_TRACKS") {
      emitPlayerTracks();
    }
  });
})();
