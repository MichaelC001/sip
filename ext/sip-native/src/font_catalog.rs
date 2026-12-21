//! [INPUT]: SipState 提供 HTTP 客户端。book_fonts 保存导入副本。zip 解压固定白名单条目。
//! [OUTPUT]: preview 只缓存已核验字节（支持 OTF 与 TTF，以及受限单条目 ZIP 提取）。add 按内容编号入库。
//! [POS]: 免费/开源字体目录只接受固定编号（43 款，覆盖明朝宋体、楷体书法、现代黑体、圆体展示、英文衬线、英文无衬线与代码等宽），全部固定 GitHub commit/release 与 SHA-256 摘要。回环服务只读缓存。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{book_db::sha256_bytes, book_fonts, state::SipState};
use anyhow::{Result, anyhow, ensure};
use serde_json::{Value, json};
use std::{
    io::{Cursor, Read},
    sync::Arc,
    time::Duration,
};
use tokio::sync::Mutex;

struct Font {
    id: &'static str,
    name: &'static str,
    ext: &'static str,
    urls: &'static [&'static str],
    download_size: Option<usize>,
    zip_entry: Option<&'static str>,
    size: usize,
    digest: &'static str,
    preview: Mutex<Option<Arc<Vec<u8>>>>,
}

// 43 款官方开源/免费字体（固定 commit SHA 或 release tag，逐字节校验大小与 SHA-256）。
static FONTS: [Font; 43] = [
    // ── 原有 3 款 ButTaiwan 2.100（保持首位以兼容既有测试与收藏映射） ──
    Font {
        id: "genyo",
        name: "源样明体",
        ext: "otf",
        urls: &[
            "https://raw.githubusercontent.com/ButTaiwan/genyo-font/880b7c9721b62ae813b737cdeca23fccba7d665b/otf/TC/GenYoMin2TC-R.otf",
            "https://cdn.jsdelivr.net/gh/ButTaiwan/genyo-font@880b7c9721b62ae813b737cdeca23fccba7d665b/otf/TC/GenYoMin2TC-R.otf",
        ],
        download_size: None,
        zip_entry: None,
        size: 16_226_288,
        digest: "585606291e7b73a4fcee260d2da291568e1c87ce5b111e8486dee69110638c5f",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "genyog",
        name: "源样黑体",
        ext: "otf",
        urls: &[
            "https://raw.githubusercontent.com/ButTaiwan/genyog-font/1f06b99e2ca9ba1aa06dc26701e1a900ffa57a91/otf/TC/GenYoGothic2TC-R.otf",
            "https://cdn.jsdelivr.net/gh/ButTaiwan/genyog-font@1f06b99e2ca9ba1aa06dc26701e1a900ffa57a91/otf/TC/GenYoGothic2TC-R.otf",
        ],
        download_size: None,
        zip_entry: None,
        size: 10_759_512,
        digest: "8f49bf82d2f47148eb54696c5c91dbe9d98d7f97f25e5a591dafab5ef8243f80",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "gensen",
        name: "源泉圆体",
        ext: "otf",
        urls: &[
            "https://raw.githubusercontent.com/ButTaiwan/gensen-font/d347d3fffcb45e08857052433a0b432ed4f7ace8/otf/TC/GenSenRounded2TC-R.otf",
            "https://cdn.jsdelivr.net/gh/ButTaiwan/gensen-font@d347d3fffcb45e08857052433a0b432ed4f7ace8/otf/TC/GenSenRounded2TC-R.otf",
        ],
        download_size: None,
        zip_entry: None,
        size: 16_182_764,
        digest: "86b50c3309e232bf51e11c75dbd2f3b37f1efef7e1c02ed221e1d3387d6c38f1",
        preview: Mutex::const_new(None),
    },
    // ── 明朝 / 宋体系列 ──
    Font {
        id: "genryu",
        name: "源流明体",
        ext: "otf",
        urls: &[
            "https://raw.githubusercontent.com/ButTaiwan/genryu-font/030cd4fa3dd6b0607c5e7f35f13977a2e0a10522/otf/TC/GenRyuMin2TC-R.otf",
            "https://cdn.jsdelivr.net/gh/ButTaiwan/genryu-font@030cd4fa3dd6b0607c5e7f35f13977a2e0a10522/otf/TC/GenRyuMin2TC-R.otf",
        ],
        download_size: None,
        zip_entry: None,
        size: 16_454_556,
        digest: "8b4988af4fb8e7fea14245fdd61fa309ad730cb7c79a5b861eabe84db5a16774",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "genwan",
        name: "源云明体",
        ext: "otf",
        urls: &[
            "https://raw.githubusercontent.com/ButTaiwan/genwan-font/25e718615173a3b51099ecc9a6bf4fa558c03fbc/otf/TC/GenWanMin2TC-R.otf",
        ],
        download_size: None,
        zip_entry: None,
        size: 22_778_196,
        digest: "028e19001e7d580f44e145eda751674528b8bb5e421887804469ae3c74fa66a6",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "huiwen",
        name: "汇文明朝体",
        ext: "ttf",
        urls: &[
            "https://raw.githubusercontent.com/bosswnx/huiwenmincho-improved/40b9dbb9bfa51bc4979b62d0dcd3bc064c5ea049/%E5%8C%AF%E6%96%87%E6%98%8E%E6%9C%9D%E9%AB%94.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 24_866_404,
        digest: "90bb5b835fd5841a46fa8fca4fe1c82aeb4b9c02be15eadc3effc60dad4fef58",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "lxgw-zhisong",
        name: "霞鹜新致宋",
        ext: "ttf",
        urls: &[
            "https://github.com/lxgw/LxgwNeoZhiSong/releases/download/v1.071/LXGWNeoZhiSong.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 10_483_620,
        digest: "fd5856f9e43513ab1ed6e50abd057b37b50f15faae1ff292c028049f168cb44f",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "lxgw-heart",
        name: "霞鹜铭心宋",
        ext: "ttf",
        urls: &[
            "https://github.com/lxgw/LxgwHeartSerif/releases/download/v1.011/LXGWHeartSerif.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 11_107_012,
        digest: "c31ad15b1b3eee633ff74ac3d7b6440a73be7286a508ad190ffbb54b3cd61c31",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "chiron-sung",
        name: "昭源宋体",
        ext: "otf",
        urls: &[
            "https://raw.githubusercontent.com/chiron-fonts/chiron-sung-hk/d86c3c7fbf41c8c7173f68443203954dd3299ec0/STATIC_OTF/ChironSungHK-R.otf",
        ],
        download_size: None,
        zip_entry: None,
        size: 24_171_768,
        digest: "6bfe507cedbf95fcbc14cd6ea180a7c694d027cc1c31800e1fd7780269b7d4f2",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "shippori",
        name: "筑紫风·しっぽり明朝",
        ext: "ttf",
        urls: &[
            "https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/shipporimincho/ShipporiMincho-Regular.ttf",
            "https://cdn.jsdelivr.net/gh/google/fonts@ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/shipporimincho/ShipporiMincho-Regular.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 8_677_284,
        digest: "769b5269f0f9bc6534b352c0e6bd856a566e03ff788f107191c2d835863570b2",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "zcool-xiaowei",
        name: "站酷小薇体",
        ext: "ttf",
        urls: &[
            "https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/zcoolxiaowei/ZCOOLXiaoWei-Regular.ttf",
            "https://cdn.jsdelivr.net/gh/google/fonts@ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/zcoolxiaowei/ZCOOLXiaoWei-Regular.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 6_313_808,
        digest: "a42b620140f493db42f741351dfbf343c0936d58588ee8004b8b2a218d997ff1",
        preview: Mutex::const_new(None),
    },
    // ── 楷体 / 书法系列 ──
    Font {
        id: "lxgw-zhenkai",
        name: "霞鹜臻楷",
        ext: "ttf",
        urls: &[
            "https://github.com/lxgw/LxgwZhenKai/releases/download/v0.828/LXGWZhenKaiSlabGB-Regular.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 17_457_748,
        digest: "0080f74d986f5f232bad9815c947fa68916edcf17c3ffbaf6a2f72021312034c",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "lxgw-screen",
        name: "霞鹜文楷屏幕版",
        ext: "ttf",
        urls: &[
            "https://github.com/lxgw/LxgwWenKai-Screen/releases/download/v1.530/LXGWWenKaiGBScreen.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 26_456_786,
        digest: "0df4009ac9dce6eb3b8cb4c4e90de67bb9745e8992a255c03a58dd5fe3f1e503",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "klee-one",
        name: "Klee One 硬笔楷书",
        ext: "ttf",
        urls: &[
            "https://raw.githubusercontent.com/fontworks-fonts/Klee/8b0532731b63ad8a445ca341d8d7d941079b83ab/fonts/ttf/KleeOne-Regular.ttf",
            "https://cdn.jsdelivr.net/gh/fontworks-fonts/Klee@8b0532731b63ad8a445ca341d8d7d941079b83ab/fonts/ttf/KleeOne-Regular.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 8_724_704,
        digest: "74cb0a6523cc22b221ceaa7b78b56cea66512ec14b4145fd0102ffe27c30d084",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "mashanzheng",
        name: "马善政毛笔楷书",
        ext: "ttf",
        urls: &[
            "https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/mashanzheng/MaShanZheng-Regular.ttf",
            "https://cdn.jsdelivr.net/gh/google/fonts@ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/mashanzheng/MaShanZheng-Regular.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 5_857_936,
        digest: "6d2546bb189c732a8ca29af9e22457b152387d158aa459e4ac2ce1e51788b7fb",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "zhimangxing",
        name: "钟齐志莽行书",
        ext: "ttf",
        urls: &[
            "https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/zhimangxing/ZhiMangXing-Regular.ttf",
            "https://cdn.jsdelivr.net/gh/google/fonts@ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/zhimangxing/ZhiMangXing-Regular.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 4_063_532,
        digest: "644e0cae9b40f0b10ab729a01bd32032e3973bac22be3dccae01bf6ae7fde969",
        preview: Mutex::const_new(None),
    },
    // ── 现代黑体系列 ──
    Font {
        id: "genseki",
        name: "源石黑体",
        ext: "otf",
        urls: &[
            "https://raw.githubusercontent.com/ButTaiwan/genseki-font/a262f8b764078353bbfa4f1124c46dd585594601/otf/TC/GenSekiGothic2TC-R.otf",
            "https://cdn.jsdelivr.net/gh/ButTaiwan/genseki-font@a262f8b764078353bbfa4f1124c46dd585594601/otf/TC/GenSekiGothic2TC-R.otf",
        ],
        download_size: None,
        zip_entry: None,
        size: 16_507_108,
        digest: "7e84d8d9a2f2daf3e46ec3992c42d4f21355089dc6e9ab46c45df3d0aa45f990",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "lxgw-xihei",
        name: "霞鹜新晰黑",
        ext: "ttf",
        urls: &[
            "https://github.com/lxgw/LxgwNeoXiHei/releases/download/v1.309/LXGWNeoXiHei.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 7_475_784,
        digest: "2e938517d1bb2d23c452829bac6c2830a4577d9eebbad22445c5c4191eb4308f",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "chiron-hei",
        name: "昭源黑体",
        ext: "otf",
        urls: &[
            "https://raw.githubusercontent.com/chiron-fonts/chiron-hei-hk/ddb5fd115d7c059fefd53927f0c67f16945f30dd/STATIC_OTF/ChironHeiHK-R.otf",
            "https://cdn.jsdelivr.net/gh/chiron-fonts/chiron-hei-hk@ddb5fd115d7c059fefd53927f0c67f16945f30dd/STATIC_OTF/ChironHeiHK-R.otf",
        ],
        download_size: None,
        zip_entry: None,
        size: 16_170_280,
        digest: "5d738a314dabee2c5d13bbe8f84576ce9ea7f881d39dc7cf1c8ee354701295fd",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "chill-round",
        name: "寒蝉圆黑体",
        ext: "otf",
        urls: &[
            "https://raw.githubusercontent.com/Warren2060/ChillRoundGothic/53505f0818983d2fcdda00dc66e051ad13e81ffb/ChillRoundGothic/ChillRoundGothic_Regular.otf",
            "https://cdn.jsdelivr.net/gh/Warren2060/ChillRoundGothic@53505f0818983d2fcdda00dc66e051ad13e81ffb/ChillRoundGothic/ChillRoundGothic_Regular.otf",
        ],
        download_size: None,
        zip_entry: None,
        size: 9_375_692,
        digest: "d09f8e91919dfe70ee1174e6a917f84fef4e13f95e5e4db9d692bc551472753d",
        preview: Mutex::const_new(None),
    },
    // ── 圆体 / 标题展示 ──
    Font {
        id: "douyin",
        name: "抖音美好体",
        ext: "ttf",
        urls: &[
            "https://raw.githubusercontent.com/bytedance/fonts/327565b61501d7a6d4902ed6ce417a7bd2ae54e6/DouyinSans/DouyinSansBold.ttf",
            "https://cdn.jsdelivr.net/gh/bytedance/fonts@327565b61501d7a6d4902ed6ce417a7bd2ae54e6/DouyinSans/DouyinSansBold.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 1_919_404,
        digest: "fbecfacdfac33982774e301073a8d357a09c698cd3134bb6ddec0f5bfc268fa1",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "smiley",
        name: "得意黑",
        ext: "otf",
        urls: &[
            "https://github.com/atelier-anchor/smiley-sans/releases/download/v2.0.1/smiley-sans-v2.0.1.zip",
        ],
        download_size: Some(5_781_344),
        zip_entry: Some("SmileySans-Oblique.otf"),
        size: 2_003_884,
        digest: "139b5dcbe70d6d52de85a62d148784c6af4bd161e38fdb62ba0c1e7e5065fca6",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "lxgw-marker",
        name: "霞鹜漫黑",
        ext: "ttf",
        urls: &[
            "https://raw.githubusercontent.com/lxgw/LxgwMarkerGothic/bce22445e60e3e41971c999825dc86f9d1a9ecdf/fonts/ttf/LXGWMarkerGothic-Regular.ttf",
            "https://cdn.jsdelivr.net/gh/lxgw/LxgwMarkerGothic@bce22445e60e3e41971c999825dc86f9d1a9ecdf/fonts/ttf/LXGWMarkerGothic-Regular.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 3_621_024,
        digest: "7b86faec87370cfb2a4c0b9ee202e94b7581cb9fd8eca364410af74661a7079d",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "zcool-huangyou",
        name: "站酷庆科黄油体",
        ext: "ttf",
        urls: &[
            "https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/zcoolqingkehuangyou/ZCOOLQingKeHuangYou-Regular.ttf",
            "https://cdn.jsdelivr.net/gh/google/fonts@ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/zcoolqingkehuangyou/ZCOOLQingKeHuangYou-Regular.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 8_328_684,
        digest: "54f0c0df4308cd74cd0f2fd3494ae054dbc4a1fd6fa7d71f4807eb4cdd8b4136",
        preview: Mutex::const_new(None),
    },
    // ── 英文衬线（latin-serif） ──
    Font {
        id: "source-serif",
        name: "Source Serif 4",
        ext: "otf",
        urls: &[
            "https://raw.githubusercontent.com/adobe-fonts/source-serif/80d3f8894c09c937bebfa9011247d2e1c79fd6f4/OTF/SourceSerif4-Regular.otf",
            "https://cdn.jsdelivr.net/gh/adobe-fonts/source-serif@80d3f8894c09c937bebfa9011247d2e1c79fd6f4/OTF/SourceSerif4-Regular.otf",
        ],
        download_size: None,
        zip_entry: None,
        size: 241_392,
        digest: "edf160d0d584deee8a3bb2c3371b2a7624ca63580fbe02c57c1f4c91e84d8787",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "literata",
        name: "Literata",
        ext: "ttf",
        urls: &[
            "https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/literata/Literata%5Bopsz%2Cwght%5D.ttf",
            "https://cdn.jsdelivr.net/gh/google/fonts@ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/literata/Literata%5Bopsz%2Cwght%5D.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 955_132,
        digest: "b41138c9373112f32abb589cc22e8674b06ed4048b0c513be922bdd26f274440",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "newsreader",
        name: "Newsreader",
        ext: "ttf",
        urls: &[
            "https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/newsreader/Newsreader%5Bopsz%2Cwght%5D.ttf",
            "https://cdn.jsdelivr.net/gh/google/fonts@ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/newsreader/Newsreader%5Bopsz%2Cwght%5D.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 451_664,
        digest: "8a08d13f8a6c0d51be379a60af84f945f65369a67e509ee3c3bdcc421254d7c1",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "lora",
        name: "Lora",
        ext: "ttf",
        urls: &[
            "https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/lora/Lora%5Bwght%5D.ttf",
            "https://cdn.jsdelivr.net/gh/google/fonts@ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/lora/Lora%5Bwght%5D.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 212_196,
        digest: "822a6621ccbe8d97d20ac88c1c41f5615c9c2c202eaa75f272cd452aac6475a7",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "eb-garamond",
        name: "EB Garamond",
        ext: "ttf",
        urls: &[
            "https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/ebgaramond/EBGaramond%5Bwght%5D.ttf",
            "https://cdn.jsdelivr.net/gh/google/fonts@ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/ebgaramond/EBGaramond%5Bwght%5D.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 851_176,
        digest: "ef9512f92f6d579e5dc75af59a5a4b1b8b47d2eda89e00b954d44520e5369027",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "crimson-pro",
        name: "Crimson Pro",
        ext: "ttf",
        urls: &[
            "https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/crimsonpro/CrimsonPro%5Bwght%5D.ttf",
            "https://cdn.jsdelivr.net/gh/google/fonts@ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/crimsonpro/CrimsonPro%5Bwght%5D.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 246_324,
        digest: "16aa9fb7300a93637da51fac03a071b2ff08b6bbf65f99c794c25f040b58af6a",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "ibm-plex-serif",
        name: "IBM Plex Serif",
        ext: "ttf",
        urls: &[
            "https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/ibmplexserif/IBMPlexSerif-Regular.ttf",
            "https://cdn.jsdelivr.net/gh/google/fonts@ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/ibmplexserif/IBMPlexSerif-Regular.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 163_068,
        digest: "e882efa9c41949a528ac2369079ec5ef050c1c996bbd0bacce3c3326d44cf80d",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "playfair",
        name: "Playfair Display",
        ext: "ttf",
        urls: &[
            "https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/playfairdisplay/PlayfairDisplay%5Bwght%5D.ttf",
            "https://cdn.jsdelivr.net/gh/google/fonts@ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/playfairdisplay/PlayfairDisplay%5Bwght%5D.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 300_724,
        digest: "c40f2293766a503bc70cce9e512ef844a4ccb7cbcde792fe2ea31d191917d8d6",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "fraunces",
        name: "Fraunces",
        ext: "ttf",
        urls: &[
            "https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/fraunces/Fraunces%5BSOFT%2CWONK%2Copsz%2Cwght%5D.ttf",
            "https://cdn.jsdelivr.net/gh/google/fonts@ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/fraunces/Fraunces%5BSOFT%2CWONK%2Copsz%2Cwght%5D.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 360_440,
        digest: "177ff6c0f14e5550a3c624247cd1189611d4eb65d000b14944c63d967958abbb",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "instrument-serif",
        name: "Instrument Serif",
        ext: "ttf",
        urls: &[
            "https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/instrumentserif/InstrumentSerif-Regular.ttf",
            "https://cdn.jsdelivr.net/gh/google/fonts@ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/instrumentserif/InstrumentSerif-Regular.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 70_012,
        digest: "498efd461f6ddfcb7a111bf9a565709d2085d48201d501ead960d93e84ffbb88",
        preview: Mutex::const_new(None),
    },
    // ── 英文无衬线（latin-sans） ──
    Font {
        id: "inter",
        name: "Inter",
        ext: "ttf",
        urls: &[
            "https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/inter/Inter%5Bopsz%2Cwght%5D.ttf",
            "https://cdn.jsdelivr.net/gh/google/fonts@ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/inter/Inter%5Bopsz%2Cwght%5D.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 876_576,
        digest: "29160a80ff49ddcab2c97711247e08b1fab27a484a329ce8b813d820dc559031",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "atkinson",
        name: "Atkinson Hyperlegible Next",
        ext: "ttf",
        urls: &[
            "https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/atkinsonhyperlegiblenext/AtkinsonHyperlegibleNext%5Bwght%5D.ttf",
            "https://cdn.jsdelivr.net/gh/google/fonts@ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/atkinsonhyperlegiblenext/AtkinsonHyperlegibleNext%5Bwght%5D.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 114_552,
        digest: "5a455d1cfa099b601ab70751bb9673e8fe1854dc4500c80e1a220d0d75e31745",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "geist",
        name: "Geist",
        ext: "ttf",
        urls: &[
            "https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/geist/Geist%5Bwght%5D.ttf",
            "https://cdn.jsdelivr.net/gh/google/fonts@ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/geist/Geist%5Bwght%5D.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 169_056,
        digest: "73894e0448cae90a92b6c2f8732b7bb9acb7b94c418bff559dad4a18e1de9659",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "ibm-plex-sans",
        name: "IBM Plex Sans",
        ext: "ttf",
        urls: &[
            "https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/ibmplexsans/IBMPlexSans%5Bwdth%2Cwght%5D.ttf",
            "https://cdn.jsdelivr.net/gh/google/fonts@ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/ibmplexsans/IBMPlexSans%5Bwdth%2Cwght%5D.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 537_244,
        digest: "3b031aa4216174205bd8471f88a49b91f093169e9e87bd5262242bc5967fe2e3",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "plus-jakarta",
        name: "Plus Jakarta Sans",
        ext: "ttf",
        urls: &[
            "https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/plusjakartasans/PlusJakartaSans%5Bwght%5D.ttf",
            "https://cdn.jsdelivr.net/gh/google/fonts@ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/plusjakartasans/PlusJakartaSans%5Bwght%5D.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 176_288,
        digest: "89b3fb38aa0d275d7a731d0d817a4f1622b316b4d7fbdedcf02ee9099ff68bc8",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "dm-sans",
        name: "DM Sans",
        ext: "ttf",
        urls: &[
            "https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/dmsans/DMSans%5Bopsz%2Cwght%5D.ttf",
            "https://cdn.jsdelivr.net/gh/google/fonts@ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/dmsans/DMSans%5Bopsz%2Cwght%5D.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 240_164,
        digest: "8cd08d97e89c24d0aa92edd2f0f4c8ee6195eee9b7c9f154865a58b02f0c1c0d",
        preview: Mutex::const_new(None),
    },
    // ── 代码等宽（mono） ──
    Font {
        id: "jetbrains-mono",
        name: "JetBrains Mono",
        ext: "ttf",
        urls: &[
            "https://raw.githubusercontent.com/JetBrains/JetBrainsMono/19371302b95d218af43299bce79ddbddd0bc364d/fonts/ttf/JetBrainsMono-Regular.ttf",
            "https://cdn.jsdelivr.net/gh/JetBrains/JetBrainsMono@19371302b95d218af43299bce79ddbddd0bc364d/fonts/ttf/JetBrainsMono-Regular.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 270_224,
        digest: "e6fd0d7e91550b3ed2b735d4312474362c4716edc4fc0577a0f61ed782d5aed1",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "fira-code",
        name: "Fira Code",
        ext: "ttf",
        urls: &[
            "https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/firacode/FiraCode%5Bwght%5D.ttf",
            "https://cdn.jsdelivr.net/gh/google/fonts@ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/firacode/FiraCode%5Bwght%5D.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 260_364,
        digest: "9335b082b3c7850d98a64b584f3417f65355f3471278bb5eeb8c6c0e8657aeeb",
        preview: Mutex::const_new(None),
    },
    Font {
        id: "ibm-plex-mono",
        name: "IBM Plex Mono",
        ext: "ttf",
        urls: &[
            "https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/ibmplexmono/IBMPlexMono-Regular.ttf",
            "https://cdn.jsdelivr.net/gh/google/fonts@ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/ibmplexmono/IBMPlexMono-Regular.ttf",
        ],
        download_size: None,
        zip_entry: None,
        size: 135_580,
        digest: "6a3412f058c7d8dfd9170c41e85ade48e5156ecb89356110ca57a0a27734af46",
        preview: Mutex::const_new(None),
    },
];

fn lookup(id: &str) -> Result<&'static Font> {
    FONTS
        .iter()
        .find(|f| f.id == id)
        .ok_or_else(|| anyhow!("未知开源字体"))
}

fn extract_font_bytes(
    raw: Vec<u8>,
    zip_entry: Option<&str>,
    expected_size: usize,
    expected_digest: &str,
) -> Result<Vec<u8>> {
    let bytes = if let Some(entry_name) = zip_entry {
        let mut archive = zip::ZipArchive::new(Cursor::new(raw))
            .map_err(|e| anyhow!("字体压缩包无效: {e}"))?;
        let entry = archive
            .by_name(entry_name)
            .map_err(|_| anyhow!("字体压缩包缺少预期文件"))?;
        let mut out = Vec::with_capacity(expected_size);
        entry
            .take((expected_size as u64).saturating_add(1))
            .read_to_end(&mut out)?;
        out
    } else {
        raw
    };
    ensure!(
        bytes.len() == expected_size && sha256_bytes(&bytes) == expected_digest,
        "字体校验失败"
    );
    Ok(bytes)
}

impl Font {
    fn custom_id(&self) -> String {
        format!("cf-{}", &self.digest[..10])
    }

    async fn download(&self, http: &reqwest::Client, url: &str) -> Result<Vec<u8>> {
        let expected_download = self.download_size.unwrap_or(self.size);
        let mut response = http
            .get(url)
            .timeout(Duration::from_secs(90))
            .send()
            .await?
            .error_for_status()?;
        if let Some(size) = response.content_length() {
            ensure!(size == expected_download as u64, "字体文件大小不符");
        }
        let mut raw = Vec::with_capacity(expected_download);
        while let Some(chunk) = response.chunk().await? {
            ensure!(
                chunk.len() <= expected_download - raw.len(),
                "字体文件超出预期大小"
            );
            raw.extend_from_slice(&chunk);
        }
        ensure!(raw.len() == expected_download, "字体下载不完整");
        extract_font_bytes(raw, self.zip_entry, self.size, self.digest)
    }

    async fn load(&self, http: &reqwest::Client) -> Result<()> {
        // 同款请求共享下载。锁只覆盖本字体，不阻塞其他字体及书库读写。
        let mut preview = self.preview.lock().await;
        if preview.is_none() {
            let mut last_err = None;
            for url in self.urls {
                match self.download(http, url).await {
                    Ok(bytes) => {
                        *preview = Some(Arc::new(bytes));
                        return Ok(());
                    }
                    Err(err) => {
                        last_err = Some(err);
                    }
                }
            }
            return Err(last_err.unwrap_or_else(|| anyhow!("字体下载失败")));
        }
        Ok(())
    }

    async fn add(&self, state: &SipState) -> Result<Value> {
        let mut preview = self.preview.lock().await;
        let db = state.book_db.lock();
        let result = if let Some(bytes) = preview.as_ref() {
            book_fonts::store(&db, self.name, self.ext, bytes, false)?
        } else {
            // 首次提交已成功但回包丢失时，重试返回同一条目。
            let app = db.get_appearance();
            let id = self.custom_id();
            let font = app
                .custom_fonts
                .iter()
                .find(|f| {
                    f.id == id && book_fonts::managed_path(&db, f).is_some_and(|p| p.is_file())
                })
                .ok_or_else(|| anyhow!("请先预览字体"))?;
            json!({ "appearance": app, "font": font })
        };
        *preview = None;
        Ok(result)
    }
}

pub async fn preview(state: &SipState, id: &str) -> Result<Value> {
    let font = lookup(id)?;
    font.load(&state.http()).await?;
    let server = &state.book_server;
    Ok(json!({
        "url": format!("{}/fonts/catalog/{}.{}?token={}", server.base_url(), font.id, font.ext, server.token)
    }))
}

pub async fn add(state: &SipState, id: &str) -> Result<Value> {
    lookup(id)?.add(state).await
}

pub fn cached(id: &str) -> Option<Arc<Vec<u8>>> {
    lookup(id).ok()?.preview.try_lock().ok()?.clone()
}

pub fn cached_with_ext(id: &str, ext: &str) -> Option<Arc<Vec<u8>>> {
    let font = lookup(id).ok()?;
    if font.ext != ext {
        return None;
    }
    font.preview.try_lock().ok()?.clone()
}

pub fn clear(custom_id: &str) {
    if let Some(font) = FONTS.iter().find(|f| f.custom_id() == custom_id) {
        if let Ok(mut preview) = font.preview.try_lock() {
            *preview = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_state::make_test_state;
    use std::{collections::HashSet, io::Write};

    #[test]
    fn catalog_ids_are_closed_and_revisions_are_fixed() {
        for input in ["", "../genyo", "genyo.otf", "https://example.com/font.otf"] {
            assert!(lookup(input).is_err());
            assert!(cached(input).is_none());
        }
        assert_eq!(FONTS.len(), 43);
        let mut ids = HashSet::new();
        let mut custom_ids = HashSet::new();
        for font in &FONTS {
            assert!(ids.insert(font.id), "duplicate id: {}", font.id);
            assert!(
                custom_ids.insert(font.custom_id()),
                "duplicate custom_id: {}",
                font.custom_id()
            );
            assert!(font.ext == "otf" || font.ext == "ttf");
            assert_eq!(
                font.zip_entry.is_some(),
                font.download_size.is_some(),
                "zip_entry and download_size mismatch for {}",
                font.id
            );
            assert_eq!(hex::decode(font.digest).unwrap().len(), 32);
            assert!(!font.urls.is_empty());
            for url in font.urls {
                assert!(url.starts_with("https://"), "non-https url: {url}");
                assert!(
                    !url.contains("/main/") && !url.contains("/master/") && !url.contains("/HEAD/"),
                    "mutable branch url: {url}"
                );
            }
        }
    }

    #[test]
    fn extract_font_bytes_handles_zip_and_rejects_mismatch() -> Result<()> {
        let payload = b"OTTO-smiley-sample";
        let expected_hash = sha256_bytes(payload);
        let mut buf = Cursor::new(Vec::new());
        {
            let mut writer = zip::ZipWriter::new(&mut buf);
            writer.start_file("SmileySans-Oblique.otf", zip::write::SimpleFileOptions::default())?;
            writer.write_all(payload)?;
            writer.finish()?;
        }
        let zipped = buf.into_inner();

        let extracted = extract_font_bytes(
            zipped.clone(),
            Some("SmileySans-Oblique.otf"),
            payload.len(),
            &expected_hash,
        )?;
        assert_eq!(extracted, payload);

        // Wrong digest rejected
        assert!(
            extract_font_bytes(
                zipped.clone(),
                Some("SmileySans-Oblique.otf"),
                payload.len(),
                "0000000000000000000000000000000000000000000000000000000000000000",
            )
            .is_err()
        );

        // Missing entry rejected
        assert!(
            extract_font_bytes(zipped, Some("Other.otf"), payload.len(), &expected_hash).is_err()
        );
        Ok(())
    }

    #[test]
    fn preview_never_fetches_from_loopback_and_checks_size_and_hash() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let state = make_test_state(temp.path());
        let server = &state.book_server;
        let url = format!("{}/fonts/catalog/genyo.otf", server.base_url());
        let authed = format!("{url}?token={}", server.token);
        let client = reqwest::Client::builder().no_proxy().build()?;
        state.rt.block_on(async {
            assert_eq!(client.get(&url).send().await?.status(), 403);
            assert_eq!(client.get(&authed).send().await?.status(), 404);
            let font = lookup("genyo")?;
            let bytes = b"OTTO-test";
            *font.preview.lock().await = Some(Arc::new(bytes.to_vec()));
            let response = client.get(&authed).send().await?;
            assert_eq!(response.headers()["content-type"], "font/otf");
            assert_eq!(response.bytes().await?.as_ref(), bytes);
            assert!(cached_with_ext("genyo", "ttf").is_none());
            assert!(font.download(&client, &authed).await.is_err());
            let bad_hash = Font {
                id: font.id,
                name: font.name,
                ext: font.ext,
                urls: font.urls,
                download_size: None,
                zip_entry: None,
                size: bytes.len(),
                digest: font.digest,
                preview: Mutex::new(None),
            };
            assert!(bad_hash.download(&client, &authed).await.is_err());
            clear(&font.custom_id());
            assert!(cached("genyo").is_none());

            // Verify TTF serving path as well (DouyinSansBold)
            let ttf_font = lookup("douyin")?;
            let ttf_bytes = b"\x00\x01\x00\x00test";
            *ttf_font.preview.lock().await = Some(Arc::new(ttf_bytes.to_vec()));
            let ttf_url = format!("{}/fonts/catalog/douyin.ttf?token={}", server.base_url(), server.token);
            let ttf_res = client.get(&ttf_url).send().await?;
            assert_eq!(ttf_res.headers()["content-type"], "font/ttf");
            assert_eq!(ttf_res.bytes().await?.as_ref(), ttf_bytes);
            clear(&ttf_font.custom_id());
            Ok(())
        })
    }

    #[test]
    fn add_keeps_reader_settings_and_never_overwrites_a_namesake() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let state = make_test_state(temp.path());
        let original = book_fonts::store(&state.book_db.lock(), "源样黑体", "otf", b"first", true)?;
        let font = lookup("genyog")?;
        assert!(state.rt.block_on(add(&state, font.id)).is_err());
        *font.preview.blocking_lock() = Some(Arc::new(b"second".to_vec()));
        let added = state.rt.block_on(add(&state, font.id))?;
        assert!(cached(font.id).is_none());
        assert_eq!(added["appearance"]["fontFamily"], "源样黑体");
        assert_eq!(added["font"]["name"], "源样黑体 (2)");
        let repeated =
            book_fonts::store(&state.book_db.lock(), "另一文件名", "otf", b"second", false)?;
        assert_eq!(repeated["font"], added["font"]);
        assert_eq!(
            repeated["appearance"]["customFonts"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        let path = added["font"]["filePath"].as_str().unwrap();
        assert_eq!(std::fs::read(path)?, b"second");
        book_fonts::delete(&state.book_db.lock(), added["font"]["id"].as_str().unwrap())?;
        assert!(!std::path::Path::new(path).exists());
        assert_eq!(
            std::fs::read(original["font"]["filePath"].as_str().unwrap())?,
            b"first"
        );
        Ok(())
    }
}
