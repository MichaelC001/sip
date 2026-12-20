"""
[INPUT]: NSH headless runner, real Sip entry point and local ACP fixture.
[OUTPUT]: Check host cleanup with an in-flight model request and no vendor login.
[POS]: Run independently because quit listeners run when NSH disposes the app.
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

# Observe the actual cleanup RPC. Do not intercept quitRequest or call quit()
# in the app. The headless engine runs quit listeners as the test ends.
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
                PATH=str(base) + os.pathsep + os.environ["PATH"],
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
