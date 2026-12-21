# assets/fonts/
> L2 | Parent: ../AGENTS.md

wenkai.woff2: fonts.ts 注册默认霞鹜文楷。
genyo-sample.png: 源样明体 TC 常规字重离线字样。
genyog-sample.png: 源样黑体 TC 常规字重离线字样。
gensen-sample.png: 源泉圆体 TC 常规字重离线字样。

OpenFontGallery 在下载前显示透明字样。使用 font_catalog.rs 指定的 OTF 文件。核对摘要后执行下列命令。样文与 OpenFontGallery 保持一致。

```sh
hb-view --font-size=60 --margin=0 --logical --background=none --output-file="$id-sample.png" "$font" '穿过林间的小路，山风翻开了书页。'
```

[PROTOCOL]: Update this header on change, then check AGENTS.md
