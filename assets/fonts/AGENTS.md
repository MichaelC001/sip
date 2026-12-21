# assets/fonts/
> L2 | Parent: ../AGENTS.md

wenkai.woff2: fonts.ts 注册默认霞鹜文楷。
*-sample.png: 43 款开源/免费目录字体的离线透明字样（与 `font_catalog.rs` 一一对应）：
- 明朝宋体（9）：`genyo`、`genryu`、`genwan`、`huiwen`、`lxgw-zhisong`、`lxgw-heart`、`chiron-sung`、`shippori`、`zcool-xiaowei`
- 楷体书法（5）：`lxgw-zhenkai`、`lxgw-screen`、`klee-one`、`mashanzheng`、`zhimangxing`
- 现代黑体（5）：`genyog`、`genseki`、`lxgw-xihei`、`chiron-hei`、`chill-round`
- 圆体展示（5）：`gensen`、`douyin`、`smiley`、`lxgw-marker`、`zcool-huangyou`
- 英文衬线（10）：`source-serif`、`literata`、`newsreader`、`lora`、`eb-garamond`、`crimson-pro`、`ibm-plex-serif`、`playfair`、`fraunces`、`instrument-serif`
- 英文无衬线（6）：`inter`、`atkinson`、`geist`、`ibm-plex-sans`、`plus-jakarta`、`dm-sans`
- 代码等宽（3）：`jetbrains-mono`、`fira-code`、`ibm-plex-mono`

OpenFontGallery 在下载前显示透明字样。使用 `font_catalog.rs` 指定的 OTF/TTF（含受限单条目 ZIP 提取）文件。核对摘要后执行下列命令。样文与 OpenFontGallery 保持一致（CJK 用中文样文，Latin/Mono 用英文与数字样文，可变字体默认追加 `--variations=wght=400`）。

```sh
hb-view --font-size=60 --margin=0 --logical --background=none --output-file="$id-sample.png" "$font" '穿过林间的小路，山风翻开了书页。'
hb-view --font-size=60 --margin=0 --logical --background=none --output-file="$id-sample.png" "$font" 'The quick brown fox jumps · 0123456789'
```

[PROTOCOL]: Update this header on change, then check AGENTS.md
