"""[INPUT]: 两份本地 MP4。ffprobe 提供媒体时间戳，ffmpeg 解码画面与声音。
[OUTPUT]: JSON 报告时间轴、原声和低变化片段。--locked 要求两片同声同帧。
[POS]: 手动验片辅助。只读成片，不访问账号。静止时长不参加通过判定。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import argparse
import hashlib
import json
import subprocess
import sys
from fractions import Fraction
from pathlib import Path


# ---- 按呈现顺序核对。音频包可早于首帧，保留编码器的预卷。 ----
def timeline(stream, packets):
    base = Fraction(stream["time_base"])
    ticks = sorted(
        (int(p["pts"]), int(p["duration"]))
        for p in packets
        if p["stream_index"] == stream["index"]
    )
    if not ticks or any(duration <= 0 for _, duration in ticks):
        raise ValueError("缺少有效的媒体时间戳")
    digest = hashlib.sha256()
    for start, duration in ticks:
        digest.update(f"{start * base},{duration * base}\n".encode())
    return {
        "start": str(int(stream["start_pts"]) * base),
        "duration": str(int(stream["duration_ts"]) * base),
        "count": len(ticks),
        "sha256": digest.hexdigest(),
    }


# ---- 只比较画面中间的区域，避开底部字幕与顶部进度条。 ----
RATE = 8
SIZE = 128 * 52
STEP = RATE // 4


def stills(raw):
    # 每隔 1/8 秒检查一次。前后相隔 1/4 秒，灰度差超过 12 的面积不足 1%。
    count, extra = divmod(len(raw), SIZE)
    if extra or count <= STEP:
        raise ValueError("可供检查的画面不足")
    frames = memoryview(raw)
    start = None
    spans = []
    for i in range(count - STEP + 1):
        quiet = False
        if i < count - STEP:
            first, last = i * SIZE, (i + STEP) * SIZE
            a = frames[first : first + SIZE]
            b = frames[last : last + SIZE]
            quiet = sum(abs(x - y) > 12 for x, y in zip(a, b)) * 100 < SIZE
        if quiet and start is None:
            start = i
        if not quiet and start is not None:
            if i - start >= 3:
                spans.append([start / RATE, i / RATE])
            start = None
    return spans


def inspect(path):
    if not path.is_file() or path.suffix.lower() != ".mp4":
        raise ValueError(f"需要本地 MP4 文件 {path.name}")
    source = ["-v", "error", "-protocol_whitelist", "file,pipe", "-f", "mov", "-i", str(path.resolve())]
    fields = "index,codec_type,time_base,width,height,start_pts,duration_ts,sample_rate,channels"
    info = json.loads(subprocess.check_output([
        "ffprobe", *source, "-show_entries", f"stream={fields}:packet=stream_index,pts,duration",
        "-of", "json",
    ]))
    pictures = [s for s in info["streams"] if s["codec_type"] == "video"]
    audio = [s for s in info["streams"] if s["codec_type"] == "audio"]
    if len(pictures) != 1 or len(audio) > 1:
        raise ValueError("验片要求一路视频和至多一路音频")
    video = pictures[0]
    decode = ["ffmpeg", "-nostdin", "-xerror", "-threads", "2", "-filter_threads", "1", *source]
    sound = None
    if audio:
        track = audio[0]
        pcm = subprocess.check_output([
            *decode, "-map", "0:a:0", "-c:a", "pcm_s16le", "-f", "hash", "-",
        ])
        sound = {
            "clock": timeline(track, info["packets"]),
            "sampleRate": int(track["sample_rate"]),
            "channels": track["channels"],
            "pcm16": pcm.decode().strip(),
        }
    frames = subprocess.check_output([
        *decode, "-map", "0:v:0", "-vf",
        f"fps={RATE},scale=128:72:flags=area,format=gray,crop=128:52:0:2",
        "-f", "rawvideo", "-",
    ])
    return {
        "file": path.name,
        "size": [video["width"], video["height"]],
        "clock": timeline(video, info["packets"]),
        "audio": sound,
        "reviewSeconds": stills(frames),
    }


def main():
    parser = argparse.ArgumentParser(description="核对两份 Sip 成片。reviewSeconds 是建议复看的低变化区间。")
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    parser.add_argument("--locked", action="store_true", help="固定声音重绘时，时间轴不同、缺音轨或声音不同均报错")
    args = parser.parse_args()
    try:
        a, b = inspect(args.before), inspect(args.after)
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        parser.error(str(error))
    same_clock = a["clock"] == b["clock"]
    same_sound = a["audio"] is not None and a["audio"] == b["audio"]
    print(json.dumps({
        "sameVideoClock": same_clock, "sameAudio": same_sound,
        "before": a, "after": b,
    }, ensure_ascii=False, indent=2))
    return 1 if args.locked and not (same_clock and same_sound) else 0


if __name__ == "__main__":
    sys.exit(main())
