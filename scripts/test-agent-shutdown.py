"""
[INPUT]: 真实 Sip 入口、NSH 无界面引擎和独立目录的模拟 ACP 程序。
[OUTPUT]: 验证测试目录隔离。模型请求进行中退出时，宿主清理子进程和临时目录。
[POS]: NSH 释放应用时触发退出回调。此测试与常规用例分开运行。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]

# -- 测试目录以外的程序不应出现在本机助手列表。 --
DISCOVERY = """
import { mount, signal, Text } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi } from "../../src/api/client";

const status = signal("pending");
mount(() => <Window id="main" title="CI"><Text>{status()}</Text></Window>);
void sipApi.detectAgents(true).then(({ agents }) => status.set(agents.length ? "unexpected" : "isolated"));
"""

# -- 观察退出调用。由 NSH 释放应用，保持原始退出路径。 --
ENTRY = """
import "../../App";
import { sipApi } from "../../src/api/client";

const shutdown = sipApi.shutdownAgentPool;
sipApi.shutdownAgentPool = async () => {
  const result = await shutdown();
  console.log("sip-agent-shutdown:" + result.drained);
  return result;
};
void sipApi.fetchAgentModels("cli-qoder-cn").catch(() => {});
"""


class AgentShutdown(unittest.TestCase):
    def test_no_discovery_outside_fixture_directory(self):
        (ROOT / "target").mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=ROOT / "target") as tmp:
            base = Path(tmp)
            entry = base / "discover.tsx"
            entry.write_text(DISCOVERY, encoding="utf8")
            isolated = base / "empty"
            isolated.mkdir()
            # PATH 中明确放置一个能运行的工具。即使构建机没有安装助手，也能验证隔离。
            decoy = base / "qoderclicn"
            decoy.write_text('#!/bin/sh\ntouch "$0.invoked"\n', encoding="utf8")
            decoy.chmod(0o700)
            env = dict(os.environ, PATH=str(base) + os.pathsep + os.environ["PATH"],
                       SUBCAST_TEST_AGENT_DIR=str(isolated), SIP_DATA_DIR=str(base / "sip"),
                       SUBCAST_DATA_DIR=str(base / "subcast"), SIP_USE_KEYCHAIN="false")
            result = subprocess.run(
                ["nsh", "test", str(entry)], cwd=ROOT, env=env, text=True,
                input='await app.waitFor("text:isolated")\n', stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            )
            self.assertEqual(result.returncode, 0, result.stdout[-1600:])
            self.assertFalse((base / "qoderclicn.invoked").exists())

    def test_quit_during_model_discovery(self):
        (ROOT / "target").mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=ROOT / "target") as tmp:
            base = Path(tmp)
            entry = base / "quit.tsx"
            entry.write_text(ENTRY, encoding="utf8")
            peer = base / "qoderclicn"
            shutil.copyfile(ROOT / "ext/subcast-core/tests/fixtures/agent.py", peer)
            peer.chmod(0o700)
            (base / "mode").write_text("stall-init", encoding="utf8")
            scratch = base / "tmp"
            scratch.mkdir()
            env = dict(
                os.environ,
                SUBCAST_TEST_AGENT_DIR=str(base),
                TMPDIR=str(scratch),
                SIP_DATA_DIR=str(base / "sip"),
                SUBCAST_DATA_DIR=str(base / "subcast"),
                SIP_USE_KEYCHAIN="false",
            )
            result = subprocess.run(
                ["nsh", "test", str(entry)],
                cwd=ROOT,
                env=env,
                text=True,
                input="await app.wait(500)\n",
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
            )
            self.assertEqual(result.returncode, 0, result.stdout[-1600:])
            self.assertTrue((base / "stalled").is_file(), "ACP handshake did not start")
            self.assertEqual(result.stdout.count("sip-agent-shutdown:"), 1)
            self.assertIn("sip-agent-shutdown:true", result.stdout)
            launch = json.loads((base / "wire.jsonl").read_text().splitlines()[0])
            workspace = Path(launch["cwd"])
            self.assertEqual(workspace.parent, scratch.resolve())
            self.assertFalse(workspace.exists())
            deadline = time.monotonic() + 4
            while time.monotonic() < deadline:
                try:
                    os.kill(launch["pid"], 0)
                except ProcessLookupError:
                    return
                time.sleep(0.05)
            self.fail("ACP process survived the host")


if __name__ == "__main__":
    unittest.main()
