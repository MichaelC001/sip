#!/usr/bin/env python3
# [INPUT]: nsh.json 的目标版本和隔离测试目录的 mcp-server.json。只允许访问本机 Sip。
# [OUTPUT]: 按发送方式与鉴权范围统计返回码、重置和无效响应。不打印令牌或正文。
# [POS]: 安装包启动后的 MCP 传输回归。只初始化、列工具和发送通知，不调用写入工具。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
import collections
import concurrent.futures
import http.client
import json
import pathlib
import sys
import time
import urllib.parse

METHODS = ("initialize", "notifications/initialized", "tools/list", "ping")
ROUNDS = 10
APP_VERSION = json.loads((pathlib.Path(__file__).resolve().parents[1] / "nsh.json").read_text(encoding="utf-8"))["version"]


def message(method, request_id):
    call = {"jsonrpc": "2.0", "method": method, "params": {}}
    if method != "notifications/initialized":
        call["id"] = request_id
    if method == "initialize":
        call["params"] = {
            "protocolVersion": "2025-03-26",
            "capabilities": {},
            "clientInfo": {"name": "Sip 客户端回归", "version": "1.0"},
        }
    return json.dumps(call, ensure_ascii=False).encode("utf-8")


def send(client, mode, auth, data):
    headers = {
        "Accept": "application/json, text/event-stream",
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2025-03-26",
    }
    if auth:
        headers["Authorization"] = auth
    if mode == "chunked":
        # 分两块传输，并让消息头独立到达。
        def chunks():
            time.sleep(0.005)
            yield data[:17]
            yield data[17:]

        client.request("POST", "/mcp", chunks(), headers, encode_chunked=True)
    elif mode == "split":
        client.putrequest("POST", "/mcp")
        for key, value in headers.items():
            client.putheader(key, value)
        client.putheader("Content-Length", str(len(data)))
        client.endheaders()
        time.sleep(0.005)
        client.send(data)
    else:
        if mode == "close":
            headers["Connection"] = "close"
        client.request("POST", "/mcp", data, headers)
    response = client.getresponse()
    return response.status, response.read()


def check(status, raw, authorized, method, request_id):
    if not authorized:
        return "401" if status == 401 and json.loads(raw).get("error") else "auth-error"
    if method == "notifications/initialized":
        return "202" if status == 202 and not raw else "notification-error"
    if status != 200:
        return "http-" + str(status)
    reply = json.loads(raw)
    if reply.get("id") != request_id or "result" not in reply:
        return "bad-rpc"
    result = reply["result"]
    if method == "initialize" and not result.get("protocolVersion"):
        return "bad-init"
    if method == "initialize" and result.get("serverInfo", {}).get("version") != APP_VERSION:
        return "version-mismatch"
    if method == "tools/list" and not result.get("tools"):
        return "no-tools"
    return "200"


def exercise(port, mode, scope, auth):
    results = collections.Counter()
    client = http.client.HTTPConnection("127.0.0.1", port, timeout=8)
    try:
        for i in range(ROUNDS * len(METHODS)):
            method = METHODS[i % len(METHODS)]
            try:
                status, raw = send(client, mode, auth, message(method, i))
                key = check(status, raw, bool(auth), method, i)
            except (OSError, http.client.HTTPException, ValueError) as exc:
                key = type(exc).__name__
                if getattr(exc, "winerror", None):
                    key += "-" + str(exc.winerror)
                client.close()
            results[key] += 1
    finally:
        client.close()
    print(mode, scope, dict(results), flush=True)
    return sum(n for key, n in results.items() if key not in {"200", "202", "401"})


def main():
    conf = json.loads(pathlib.Path(sys.argv[1]).read_text(encoding="utf-8"))
    url = urllib.parse.urlsplit(conf["url"])
    if url.scheme != "http" or url.hostname != "127.0.0.1" or url.path != "/mcp" or not url.port:
        raise SystemExit("Unexpected test endpoint")
    scopes = [("read", conf["readOnlyAuthorization"]), ("write", conf["authorization"]), ("anonymous", "")]
    if not all(value.startswith("Bearer ") and len(value) > 7 for _, value in scopes[:2]):
        raise SystemExit("Missing test credentials")
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        tasks = [pool.submit(exercise, url.port, mode, role, auth)
                 for mode in ("close", "keep-alive", "split", "chunked") for role, auth in scopes]
        failures = sum(job.result() for job in tasks)
    print(f"Expected version {APP_VERSION}. MCP POST: {len(tasks) * ROUNDS * len(METHODS)}, failures: {failures}", flush=True)
    return int(failures > 0)


if __name__ == "__main__":
    sys.exit(main())
