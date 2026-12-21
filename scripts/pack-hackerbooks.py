#!/usr/bin/env python3
# [INPUT]: Hacker Books 站点的 data、covers 目录与 cwebp，--sample 示例书目，或 --slim-existing 从现有完整快照剥离封面与冷门详情。
# [OUTPUT]: 生成离线书目索引。--verify-sample 在内存里重建示例，逐字节核对本地快照。
# [POS]: 仅在更新数据时手动运行。日常构建直接嵌入快照。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
import gzip
import io
import json
import struct
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ARG1 = sys.argv[1] if len(sys.argv) > 1 else ""
SLIM_FLAG = "--slim" in sys.argv[1:] or ARG1 == "--slim-existing"
SITE = Path(ARG1) if ARG1 else Path("--sample")
OUT = Path(__file__).resolve().parents[1] / "ext/sip-native/assets/hackerbooks.bin"


def read(name):
    return json.loads((SITE / "data" / (name + ".json")).read_bytes())


def encoded(data):
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()
    return gzip.compress(raw, compresslevel=6, mtime=0)


def thumbnail(cover):
    file = SITE / "covers" / f"{cover}.webp"
    if not file.exists():
        return cover, None
    result = subprocess.check_output([
        "cwebp", "-quiet", "-resize", "84", "120", "-q", "65", str(file), "-o", "-"
    ])
    if result[8:12] != b"WEBP":
        raise ValueError(file)
    return cover, result


def detail(work):
    src = read("book/" + work)
    if src["id"] != work:
        raise ValueError(work)
    # 与发现页一致，优先中文，只展示前三条精选书评。
    out = {"id": work, "desc": src.get("dz") or src.get("desc")}
    out["why"] = {"why": (src.get("why") or {}).get("why", [])}
    out["comments"] = [
        {"id": c["id"], "by": c.get("by"), "sv": c.get("sv"), "x": c.get("zh") or c.get("x")}
        for c in (src.get("comments") or [])[:3]
    ]
    return encoded(out)


def pack(stream):
    index = {}

    def add(key, data):
        if key in index:
            raise ValueError(key)
        index[key] = (stream.tell(), len(data))
        stream.write(data)

    if ARG1 == "--slim-existing":
        raw_bin = OUT.read_bytes()
        idx_len = struct.unpack("<I", raw_bin[-4:])[0]
        idx_pos = len(raw_bin) - 4 - idx_len
        old_index = json.loads(gzip.decompress(raw_bin[idx_pos : len(raw_bin) - 4]))
        keep_keys = ("books", "books-top", "topics", "co-index", "paths", "sample")
        for key in keep_keys:
            if key in old_index:
                s, l = old_index[key]
                add(key, raw_bin[s : s + l])
        if "sample" in old_index:
            for key, (s, l) in old_index.items():
                if key.startswith("OL") and key.endswith("W"):
                    add(key, raw_bin[s : s + l])
    elif SITE == Path("--sample") or ARG1 == "--verify-sample":
        books = json.loads(Path(__file__).with_name("sample-books.json").read_bytes())
        add("sample", encoded(True))
        for item in books:
            item["tp"] = ["sample"]
            add(item["id"], encoded({"id": item["id"], "desc": "示例书目，仅含图书信息。"}))
        for key in ("books", "books-top"):
            add(key, encoded(books))
        add("topics", encoded([{"slug": "sample", "name": "示例书目", "n": len(books)}]))
        add("paths", encoded({}))
        add("co-index", encoded({}))
    else:
        pack_catalog(add, stream, include_assets=not SLIM_FLAG)
    table = encoded(index)
    stream.write(table)
    stream.write(len(table).to_bytes(4, "little"))
    print(stream.tell(), "bytes total")


def pack_catalog(add, stream, include_assets=False):
    books = read("books")
    if len(books) != read("meta")["n_books"]:
        raise ValueError("书目不完整")
    missing = set()
    if include_assets:
        ids = sorted({b["c"] for b in books if (b.get("c") or 0) > 0})
        with ThreadPoolExecutor(max_workers=6) as pool:
            for cover, webp in pool.map(thumbnail, ids):
                if webp:
                    add(f"cover/{cover}", webp)
                else:
                    missing.add(cover)
        print(len(ids) - len(missing), "covers", stream.tell(), "bytes, missing:", sorted(missing))
        if len(missing) > 2:
            raise ValueError("请检查封面镜像")
        for book in books:
            add(book["id"], detail(book["id"]))
    for name in ("books", "books-top"):
        items = books if name == "books" else read(name)
        if missing:
            for item in items:
                if item.get("c") in missing:
                    item.pop("c")
        add(name, encoded(items))
    for name in ("topics", "co-index", "paths"):
        add(name, encoded(read(name)))

if __name__ == "__main__":
    if ARG1 == "--verify-sample":
        sample = io.BytesIO()
        pack(sample)
        raise SystemExit(0 if OUT.is_file() and OUT.read_bytes() == sample.getvalue() else 1)
    temp = OUT.with_suffix(".tmp")
    with temp.open("wb") as stream:
        pack(stream)
    temp.replace(OUT)
