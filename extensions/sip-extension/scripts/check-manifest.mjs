/**
 * [INPUT]: package.json 版本与 WXT 生成的 manifest.json。
 * [OUTPUT]: 校验浏览器版本、命令和入口文件。发现缺件时终止构建。
 * [POS]: 网页扩展和 Safari 原生封装共用的产物检查。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const [browser, bundleDir] = process.argv.slice(2);
assert.ok(browser === "chrome" || browser === "safari");
const mv = browser === "chrome" ? 3 : 2;
const root = bundleDir ?? `.output/${browser}-mv${mv}`;
const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
assert.equal(manifest.version, pkg.version);
assert.equal(manifest.manifest_version, mv);
assert.ok(Object.values(manifest.commands).filter((cmd) => cmd.suggested_key).length <= 4,
  "默认快捷键最多四个");
assert.ok(manifest.commands["open-spotlight"], "缺少知识库检索命令");

const files = [
  ...Object.values(manifest.icons),
  ...manifest.content_scripts.flatMap((entry) => entry.js),
];
if (browser === "chrome") {
  files.push(manifest.action.default_popup, manifest.background.service_worker, manifest.side_panel.default_path);
  files.push(...manifest.web_accessible_resources.flatMap((entry) => entry.resources));
} else {
  assert.ok(!manifest.side_panel && !manifest.permissions.includes("sidePanel"));
  files.push(manifest.browser_action.default_popup, ...manifest.background.scripts, ...manifest.web_accessible_resources);
}
assert.ok(files.includes("yt-hook.js"));
for (const file of new Set(files)) {
  assert.ok(statSync(join(root, file)).isFile(), file);
}
console.log(`${browser} MV${mv} · ${pkg.version} · 已核对 ${new Set(files).size} 个入口文件`);
