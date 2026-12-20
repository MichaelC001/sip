"""[INPUT]: 合成灰度帧、不同时间基和本机 FFmpeg 合成的短 MP4。
[OUTPUT]: 验证逐帧时钟、缺声、音高变化与停留片段的判定。
[POS]: 本地运行 python3 scripts/test-video-pair.py。无需服务、素材和用户数据。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import json
import runpy
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("check-video-pair.py")
check = runpy.run_path(str(SCRIPT))


class VideoPair(unittest.TestCase):
    def test_clock_normalizes_units_and_decode_order_but_catches_a_shift(self):
        def clock(ticks, scale):
            stream = {"index": 0, "time_base": f"1/{scale}", "start_pts": 0, "duration_ts": scale}
            packets = [{"stream_index": 0, "pts": n, "duration": scale // 4} for n in ticks]
            return check["timeline"](stream, packets)

        a = clock([0, 6, 3, 9], 12)
        self.assertEqual(a, clock([0, 500, 1000, 1500], 2000))
        self.assertNotEqual(a, clock([0, 500, 1001, 1500], 2000))

    def test_repeated_images_and_brief_pauses(self):
        size = check["SIZE"]
        frame = bytes([160]) * size
        self.assertEqual(check["stills"](frame * 12), [[0, 1.25]])
        self.assertEqual(check["stills"](frame * 4), [])
        self.assertEqual(check["stills"](b"".join(bytes([10 * n]) * size for n in range(16))), [])
        with self.assertRaises(ValueError):
            check["stills"](frame[:-1])

    def test_the_locked_check_only_accepts_the_same_track_and_clock(self):
        with tempfile.TemporaryDirectory() as tmp:
            def create(name, backdrop, frequency):
                path = Path(tmp) / (name + ".mp4")
                audio = ["-f", "lavfi", "-i", f"sine=f={frequency}:d=2:r=48000"] if frequency else []
                subprocess.run([
                    "ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i",
                    f"{backdrop}s=320x180:d=2:r=24", *audio, "-c:v", "mpeg4", "-threads", "1", path,
                ], check=True)
                return path

            still = create("留白", "color=c=black:", 440)
            animated = create("motion", "testsrc2=", 440)
            retuned = create("变调", "color=c=white:", 660)
            mute = create("无声", "color=c=black:", None)

            def compare(other, code, *flags):
                result = subprocess.run(
                    [sys.executable, SCRIPT, still, other, *flags],
                    check=False, stdout=subprocess.PIPE,
                )
                self.assertEqual(result.returncode, code)
                return json.loads(result.stdout)

            pair = compare(animated, 0, "--locked")
            self.assertTrue(pair["sameVideoClock"] and pair["sameAudio"])
            self.assertTrue(pair["before"]["reviewSeconds"])
            self.assertFalse(pair["after"]["reviewSeconds"])
            self.assertFalse(compare(retuned, 1, "--locked")["sameAudio"])
            self.assertFalse(compare(mute, 1, "--locked")["sameAudio"])
            self.assertFalse(compare(mute, 0)["sameAudio"])


if __name__ == "__main__":
    unittest.main()
