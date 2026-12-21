/**
 * [INPUT]: desktopFiles 与 NSH 的 url、os 标准模块。
 * [OUTPUT]: 校验保留字符、系统原生路径与远程媒体地址的边界。
 * [POS]: 书架、媒体和设置共用的路径与提示回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import { platform } from "os";
import { desktopFileLabels, localFilePath, toFileUrl } from "../src/utils/desktopFiles";

test("系统文件管理器和回收站名称按实际平台显示", () => {
  expect(desktopFileLabels("windows").open).toBe("在资源管理器中打开");
  expect(desktopFileLabels("win32").trash).toBe("回收站");
  expect(desktopFileLabels("macos").trash).toBe("废纸篓");
  expect(desktopFileLabels("macos").reveal).toBe("在访达中显示");
  expect(desktopFileLabels("linux").manager).toBe("文件管理器");
});

test("本机文件地址保留中文、空格、井号和原样的百分号", () => {
  const path = platform() === "windows" ? "D:\\本机 资料\\#100%20.wav" : "/tmp/本机 资料/#100%20.wav";
  const url = toFileUrl(path);
  expect(url.startsWith("file:///")).toBe(true);
  expect(url).toContain("%20");
  expect(url).toContain("%23100%2520.wav");
  expect(localFilePath(url + "?a=1#section")).toBe(path);
  expect(toFileUrl(url)).toBe(url);
  expect(localFilePath(path)).toBe(path);
  expect(localFilePath("file:///.file/id=56.3")).toBe("file:///.file/id=56.3");
  expect(toFileUrl("https://example.org/a.mp4")).toBe("https://example.org/a.mp4");
});
