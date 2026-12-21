/**
 * [INPUT]: 默认内置霞鹜文楷与按需缓存字体、cosmic_text、tiny_skia 和 image。
 * [OUTPUT]: caption_metrics 核实字幕字族并返回行数和行宽。提供 Joka 主题、字体匹配、热加载缓存字体、排版度量、绘图和 PNG 编码。
 * [POS]: 多页卡片和单张海报共用画布。启动仅载入文楷，其余字体下载后即时热加载。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use anyhow::{Result, anyhow};
use cosmic_text::{
    Align, Attrs, Buffer, Color as TextColor, Family, FontSystem, Metrics, Shaping, SwashCache,
    Weight, Wrap,
};
use image::codecs::png::{CompressionType, FilterType, PngEncoder};
use image::{ExtendedColorType, ImageEncoder};
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde_json::{Value, json};
use tiny_skia::{
    FillRule, GradientStop, LinearGradient, Paint, PathBuilder, Pixmap, Point,
    PremultipliedColorU8, RadialGradient, Rect, SpreadMode, Stroke, Transform,
};

pub(crate) const CARD_W: u32 = 1080;
pub(crate) const CARD_H: u32 = 1440;

pub(crate) const FAM_WENKAI: &str = "LXGW WenKai";
pub(crate) const FAM_SERIF: &str = "Noto Serif SC";
pub(crate) const FAM_SANS: &str = "Noto Sans CJK SC";
pub(crate) const FAM_SMILEY: &str = "Smiley Sans";

#[derive(Clone, Copy)]
pub(crate) struct Rgba(pub u8, pub u8, pub u8, pub u8);

impl Rgba {
    pub fn skia(self) -> tiny_skia::Color {
        tiny_skia::Color::from_rgba8(self.0, self.1, self.2, self.3)
    }
    fn text(self) -> TextColor {
        TextColor::rgba(self.0, self.1, self.2, self.3)
    }
    pub fn with_alpha(self, a: u8) -> Self {
        Rgba(self.0, self.1, self.2, a)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum StageKind {
    Magazine,
    PeachAura,
    SwissGrid,
    InkMountain,
    MuseumGold,
    ObsidianHalo,
    Risograph,
    CeladonMesh,
}

#[derive(Clone, Copy)]
pub(crate) struct JokaTheme {
    pub id: &'static str,
    pub name: &'static str,
    pub tag: &'static str,
    pub bg_hex: &'static str,
    pub accent_hex: &'static str,
    pub stage: StageKind,
    pub title_font: &'static str,
    pub body_font: &'static str,
    pub bg_top: Rgba,
    pub bg_bottom: Rgba,
    pub surface: Rgba,
    pub surface_soft: Rgba,
    pub ink: Rgba,
    pub muted: Rgba,
    pub accent: Rgba,
    pub accent2: Rgba,
    pub rule: Rgba,
    pub dark: bool,
}

const JOKA_THEMES: &[JokaTheme] = &[
    JokaTheme {
        id: "magazine",
        name: "大刊封面",
        tag: "宣纸朱砂",
        bg_hex: "#F7F4EC",
        accent_hex: "#C93326",
        stage: StageKind::Magazine,
        title_font: FAM_SERIF,
        body_font: FAM_WENKAI,
        bg_top: Rgba(246, 242, 234, 255),
        bg_bottom: Rgba(238, 232, 220, 255),
        surface: Rgba(255, 254, 250, 255),
        surface_soft: Rgba(249, 244, 237, 255),
        ink: Rgba(24, 22, 20, 255),
        muted: Rgba(116, 110, 102, 255),
        accent: Rgba(201, 51, 38, 255),
        accent2: Rgba(196, 138, 66, 255),
        rule: Rgba(228, 222, 212, 255),
        dark: false,
    },
    JokaTheme {
        id: "peach",
        name: "晨曦桃霞",
        tag: "柔光渐层",
        bg_hex: "#F9D5C5",
        accent_hex: "#C94A29",
        stage: StageKind::PeachAura,
        title_font: FAM_WENKAI,
        body_font: FAM_WENKAI,
        bg_top: Rgba(255, 245, 236, 255),
        bg_bottom: Rgba(244, 218, 227, 255),
        surface: Rgba(255, 254, 252, 236),
        surface_soft: Rgba(253, 240, 232, 240),
        ink: Rgba(44, 30, 28, 255),
        muted: Rgba(134, 106, 100, 255),
        accent: Rgba(201, 74, 41, 255),
        accent2: Rgba(233, 180, 216, 255),
        rule: Rgba(240, 219, 212, 255),
        dark: false,
    },
    JokaTheme {
        id: "swiss",
        name: "建筑蓝图",
        tag: "包豪斯格",
        bg_hex: "#F6F5F0",
        accent_hex: "#1D4ED8",
        stage: StageKind::SwissGrid,
        title_font: FAM_SMILEY,
        body_font: FAM_SANS,
        bg_top: Rgba(246, 245, 240, 255),
        bg_bottom: Rgba(239, 241, 244, 255),
        surface: Rgba(255, 255, 254, 246),
        surface_soft: Rgba(238, 243, 254, 255),
        ink: Rgba(18, 24, 38, 255),
        muted: Rgba(96, 108, 128, 255),
        accent: Rgba(29, 78, 216, 255),
        accent2: Rgba(14, 165, 233, 255),
        rule: Rgba(214, 222, 235, 255),
        dark: false,
    },
    JokaTheme {
        id: "ink",
        name: "远山墨韵",
        tag: "宋式青绿",
        bg_hex: "#F5F3EB",
        accent_hex: "#2D6A4F",
        stage: StageKind::InkMountain,
        title_font: FAM_SERIF,
        body_font: FAM_WENKAI,
        bg_top: Rgba(245, 243, 235, 255),
        bg_bottom: Rgba(228, 236, 230, 255),
        surface: Rgba(254, 253, 249, 244),
        surface_soft: Rgba(238, 245, 240, 245),
        ink: Rgba(26, 42, 35, 255),
        muted: Rgba(98, 118, 108, 255),
        accent: Rgba(45, 106, 79, 255),
        accent2: Rgba(116, 152, 134, 255),
        rule: Rgba(214, 224, 216, 255),
        dark: false,
    },
    JokaTheme {
        id: "museum",
        name: "美术馆标牌",
        tag: "典藏鎏金",
        bg_hex: "#ECE9E1",
        accent_hex: "#A67C37",
        stage: StageKind::MuseumGold,
        title_font: FAM_SERIF,
        body_font: FAM_SERIF,
        bg_top: Rgba(238, 234, 226, 255),
        bg_bottom: Rgba(226, 221, 210, 255),
        surface: Rgba(253, 251, 246, 255),
        surface_soft: Rgba(246, 241, 232, 255),
        ink: Rgba(30, 27, 23, 255),
        muted: Rgba(118, 108, 94, 255),
        accent: Rgba(166, 124, 55, 255),
        accent2: Rgba(198, 160, 96, 255),
        rule: Rgba(222, 212, 194, 255),
        dark: false,
    },
    JokaTheme {
        id: "risograph",
        name: "孔版双色",
        tag: "红蓝印刷",
        bg_hex: "#F7F4EC",
        accent_hex: "#EA580C",
        stage: StageKind::Risograph,
        title_font: FAM_SMILEY,
        body_font: FAM_WENKAI,
        bg_top: Rgba(247, 244, 236, 255),
        bg_bottom: Rgba(243, 238, 226, 255),
        surface: Rgba(255, 253, 248, 238),
        surface_soft: Rgba(253, 241, 234, 240),
        ink: Rgba(24, 24, 34, 255),
        muted: Rgba(106, 104, 114, 255),
        accent: Rgba(234, 88, 12, 255),
        accent2: Rgba(37, 99, 235, 255),
        rule: Rgba(228, 220, 208, 255),
        dark: false,
    },
    JokaTheme {
        id: "celadon",
        name: "青瓷微风",
        tag: "雾蓝光晕",
        bg_hex: "#E2F3EC",
        accent_hex: "#0F766E",
        stage: StageKind::CeladonMesh,
        title_font: FAM_WENKAI,
        body_font: FAM_SANS,
        bg_top: Rgba(226, 244, 238, 255),
        bg_bottom: Rgba(224, 230, 252, 255),
        surface: Rgba(255, 255, 255, 236),
        surface_soft: Rgba(234, 246, 248, 244),
        ink: Rgba(22, 36, 56, 255),
        muted: Rgba(92, 112, 136, 255),
        accent: Rgba(15, 118, 110, 255),
        accent2: Rgba(99, 102, 241, 255),
        rule: Rgba(212, 228, 236, 255),
        dark: false,
    },
    JokaTheme {
        id: "obsidian",
        name: "黑金日珥",
        tag: "暗夜流光",
        bg_hex: "#0E0F14",
        accent_hex: "#F59E0B",
        stage: StageKind::ObsidianHalo,
        title_font: FAM_SMILEY,
        body_font: FAM_SANS,
        bg_top: Rgba(12, 13, 18, 255),
        bg_bottom: Rgba(28, 22, 16, 255),
        surface: Rgba(22, 23, 28, 236),
        surface_soft: Rgba(38, 34, 28, 240),
        ink: Rgba(246, 244, 238, 255),
        muted: Rgba(168, 160, 148, 255),
        accent: Rgba(245, 158, 11, 255),
        accent2: Rgba(234, 88, 12, 255),
        rule: Rgba(62, 56, 48, 255),
        dark: true,
    },
];

struct CardFontState {
    fonts: FontSystem,
    swash: SwashCache,
    loaded_paths: std::collections::HashSet<std::path::PathBuf>,
}

static CARD_FONTS: Lazy<Mutex<CardFontState>> = Lazy::new(|| {
    // Load bundled LXGW WenKai + any already-cached optional built-in fonts from disk
    let mut db = cosmic_text::fontdb::Database::new();
    db.load_font_data(crate::font_assets::wenkai_ttf_bytes().to_vec());
    db.set_sans_serif_family(FAM_WENKAI);
    db.set_serif_family(FAM_WENKAI);
    let mut loaded_paths = std::collections::HashSet::new();
    if let Ok(dir) = crate::state::sip_data_dir() {
        for path in crate::font_assets::cached_sfnt_paths(&dir) {
            if let Ok(bytes) = std::fs::read(&path) {
                db.load_font_data(bytes);
                loaded_paths.insert(path);
            }
        }
    }
    let fonts = FontSystem::new_with_locale_and_db("zh-CN".to_string(), db);
    Mutex::new(CardFontState {
        fonts,
        swash: SwashCache::new(),
        loaded_paths,
    })
});

pub fn load_cached_font_into_system(path: &std::path::Path) {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(ext.as_str(), "ttf" | "otf") {
        return;
    }
    let mut guard = CARD_FONTS.lock();
    if guard.loaded_paths.contains(path) {
        return;
    }
    if let Ok(bytes) = std::fs::read(path) {
        guard.fonts.db_mut().load_font_data(bytes);
        guard.loaded_paths.insert(path.to_path_buf());
    }
}

fn has_family(db: &cosmic_text::fontdb::Database, family: &str) -> bool {
    db.faces()
        .any(|f| f.families.iter().any(|(name, _)| name == family))
}

pub(crate) fn theme_by_id(id: &str) -> &'static JokaTheme {
    JOKA_THEMES
        .iter()
        .find(|t| t.id == id)
        .unwrap_or(&JOKA_THEMES[0])
}

pub(crate) fn resolve_font_override<'a>(font_id: Option<&str>, fallback: &'a str) -> &'a str {
    match font_id.unwrap_or("auto") {
        "wenkai" => FAM_WENKAI,
        "serif" => FAM_SERIF,
        "sans" => FAM_SANS,
        "smiley" => FAM_SMILEY,
        _ => fallback,
    }
}

pub fn themes_json() -> Vec<Value> {
    JOKA_THEMES
        .iter()
        .map(|t| {
            json!({
                "id": t.id,
                "name": t.name,
                "tag": t.tag,
                "bg": t.bg_hex,
                "accent": t.accent_hex,
                "dark": t.dark,
            })
        })
        .collect()
}

pub(crate) fn rounded_rect(x: f32, y: f32, w: f32, h: f32, r: f32) -> Option<tiny_skia::Path> {
    let r = r.min(w * 0.5).min(h * 0.5).max(0.0);
    let mut pb = PathBuilder::new();
    if r <= 0.5 {
        pb.push_rect(Rect::from_xywh(x, y, w, h)?);
        return pb.finish();
    }
    let k = 0.55228475 * r;
    pb.move_to(x + r, y);
    pb.line_to(x + w - r, y);
    pb.cubic_to(x + w - r + k, y, x + w, y + r - k, x + w, y + r);
    pb.line_to(x + w, y + h - r);
    pb.cubic_to(x + w, y + h - r + k, x + w - r + k, y + h, x + w - r, y + h);
    pb.line_to(x + r, y + h);
    pb.cubic_to(x + r - k, y + h, x, y + h - r + k, x, y + h - r);
    pb.line_to(x, y + r);
    pb.cubic_to(x, y + r - k, x + r - k, y, x + r, y);
    pb.close();
    pb.finish()
}

pub(crate) fn fill_rect(pm: &mut Pixmap, x: f32, y: f32, w: f32, h: f32, c: Rgba) {
    if let Some(rect) = Rect::from_xywh(x, y, w, h) {
        let mut p = Paint::default();
        p.set_color(c.skia());
        p.anti_alias = w >= 2.0 && h >= 2.0;
        pm.fill_rect(rect, &p, Transform::identity(), None);
    }
}

pub(crate) fn fill_rrect(pm: &mut Pixmap, x: f32, y: f32, w: f32, h: f32, r: f32, c: Rgba) {
    if let Some(path) = rounded_rect(x, y, w, h, r) {
        let mut p = Paint::default();
        p.set_color(c.skia());
        p.anti_alias = true;
        pm.fill_path(&path, &p, FillRule::Winding, Transform::identity(), None);
    }
}

pub(crate) fn stroke_rrect(
    pm: &mut Pixmap,
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    r: f32,
    c: Rgba,
    width: f32,
) {
    if let Some(path) = rounded_rect(x, y, w, h, r) {
        let mut p = Paint::default();
        p.set_color(c.skia());
        p.anti_alias = true;
        let st = Stroke {
            width,
            ..Default::default()
        };
        pm.stroke_path(&path, &p, &st, Transform::identity(), None);
    }
}

pub(crate) fn fill_circle(pm: &mut Pixmap, cx: f32, cy: f32, r: f32, c: Rgba) {
    if let Some(path) = rounded_rect(cx - r, cy - r, r * 2.0, r * 2.0, r) {
        let mut p = Paint::default();
        p.set_color(c.skia());
        p.anti_alias = true;
        pm.fill_path(&path, &p, FillRule::Winding, Transform::identity(), None);
    }
}

pub(crate) fn fill_gradient(pm: &mut Pixmap, top: Rgba, bottom: Rgba) {
    let w = pm.width() as f32;
    let h = pm.height() as f32;
    if let Some(rect) = Rect::from_xywh(0.0, 0.0, w, h) {
        let stops = vec![
            GradientStop::new(0.0, top.skia()),
            GradientStop::new(1.0, bottom.skia()),
        ];
        if let Some(shader) = LinearGradient::new(
            Point::from_xy(0.0, 0.0),
            Point::from_xy(w * 0.35, h),
            stops,
            SpreadMode::Pad,
            Transform::identity(),
        ) {
            let mut p = Paint::default();
            p.shader = shader;
            pm.fill_rect(rect, &p, Transform::identity(), None);
        }
    }
}

pub(crate) fn fill_radial_glow(pm: &mut Pixmap, cx: f32, cy: f32, radius: f32, inner: Rgba) {
    let w = pm.width() as f32;
    let h = pm.height() as f32;
    if let Some(rect) = Rect::from_xywh(0.0, 0.0, w, h) {
        let stops = vec![
            GradientStop::new(0.0, inner.skia()),
            GradientStop::new(0.55, inner.with_alpha(inner.3 / 3).skia()),
            GradientStop::new(1.0, inner.with_alpha(0).skia()),
        ];
        if let Some(shader) = RadialGradient::new(
            Point::from_xy(cx, cy),
            Point::from_xy(cx, cy),
            radius,
            stops,
            SpreadMode::Pad,
            Transform::identity(),
        ) {
            let mut p = Paint::default();
            p.shader = shader;
            pm.fill_rect(rect, &p, Transform::identity(), None);
        }
    }
}

pub(crate) fn paint_ink_mountains(pm: &mut Pixmap, c1: Rgba, c2: Rgba) {
    let w = pm.width() as f32;
    let h = pm.height() as f32;
    // Far misty ridge
    let mut pb = PathBuilder::new();
    pb.move_to(0.0, h);
    pb.line_to(0.0, h * 0.78);
    pb.cubic_to(w * 0.25, h * 0.66, w * 0.55, h * 0.84, w, h * 0.72);
    pb.line_to(w, h);
    pb.close();
    if let Some(path) = pb.finish() {
        let mut p = Paint::default();
        p.set_color(c1.skia());
        p.anti_alias = true;
        pm.fill_path(&path, &p, FillRule::Winding, Transform::identity(), None);
    }
    // Near deeper ridge
    let mut pb2 = PathBuilder::new();
    pb2.move_to(0.0, h);
    pb2.line_to(0.0, h * 0.88);
    pb2.cubic_to(w * 0.35, h * 0.77, w * 0.68, h * 0.90, w, h * 0.81);
    pb2.line_to(w, h);
    pb2.close();
    if let Some(path) = pb2.finish() {
        let mut p = Paint::default();
        p.set_color(c2.skia());
        p.anti_alias = true;
        pm.fill_path(&path, &p, FillRule::Winding, Transform::identity(), None);
    }
}

pub(crate) fn paint_stage_backdrop(pm: &mut Pixmap, theme: &JokaTheme) {
    let w = pm.width() as f32;
    let h = pm.height() as f32;
    fill_gradient(pm, theme.bg_top, theme.bg_bottom);

    match theme.stage {
        StageKind::Magazine => {
            fill_radial_glow(pm, w * 0.84, h * 0.14, w * 0.58, Rgba(201, 51, 38, 22));
            fill_radial_glow(pm, w * 0.14, h * 0.88, w * 0.55, Rgba(196, 138, 66, 26));
        }
        StageKind::PeachAura => {
            fill_radial_glow(pm, w * 0.18, h * 0.16, w * 0.72, Rgba(251, 182, 148, 128));
            fill_radial_glow(pm, w * 0.86, h * 0.32, w * 0.68, Rgba(233, 213, 255, 118));
            fill_radial_glow(pm, w * 0.52, h * 0.88, w * 0.74, Rgba(253, 224, 171, 110));
        }
        StageKind::SwissGrid => {
            let step = 64.0f32;
            let gc = Rgba(24, 30, 48, 16);
            let mut x = step;
            while x < w {
                fill_rect(pm, x, 0.0, 1.2, h, gc);
                x += step;
            }
            let mut y = step;
            while y < h {
                fill_rect(pm, 0.0, y, w, 1.2, gc);
                y += step;
            }
            // Bauhaus calibration crosshairs
            let cc = Rgba(29, 78, 216, 75);
            for cx in [step * 2.0, step * 8.0, step * 14.0] {
                for cy in [step * 2.0, step * 11.0, step * 20.0] {
                    fill_rect(pm, cx - 8.0, cy - 0.8, 16.0, 1.6, cc);
                    fill_rect(pm, cx - 0.8, cy - 8.0, 1.6, 16.0, cc);
                }
            }
        }
        StageKind::InkMountain => {
            fill_radial_glow(pm, w * 0.78, h * 0.18, w * 0.55, Rgba(190, 214, 200, 86));
            paint_ink_mountains(pm, Rgba(72, 112, 92, 46), Rgba(45, 92, 70, 62));
        }
        StageKind::MuseumGold => {
            fill_radial_glow(pm, w * 0.5, h * 0.12, w * 0.75, Rgba(255, 250, 240, 110));
            stroke_rrect(
                pm,
                26.0,
                26.0,
                w - 52.0,
                h - 52.0,
                18.0,
                Rgba(166, 124, 55, 70),
                1.5,
            );
        }
        StageKind::Risograph => {
            // Bold overlapping translucent risograph print discs
            fill_circle(pm, w * 0.88, h * 0.13, 210.0, Rgba(37, 99, 235, 36));
            fill_circle(pm, w * 0.74, h * 0.21, 140.0, Rgba(234, 88, 12, 34));
            fill_circle(pm, w * 0.12, h * 0.88, 195.0, Rgba(234, 88, 12, 28));
            fill_circle(pm, w * 0.24, h * 0.82, 125.0, Rgba(37, 99, 235, 24));
        }
        StageKind::CeladonMesh => {
            fill_radial_glow(pm, w * 0.20, h * 0.18, w * 0.75, Rgba(167, 243, 208, 125));
            fill_radial_glow(pm, w * 0.85, h * 0.35, w * 0.68, Rgba(186, 230, 253, 128));
            fill_radial_glow(pm, w * 0.45, h * 0.86, w * 0.72, Rgba(221, 214, 254, 112));
        }
        StageKind::ObsidianHalo => {
            // Solar eclipse golden halo glow
            fill_radial_glow(pm, w * 0.82, h * 0.14, w * 0.62, Rgba(245, 158, 11, 108));
            fill_radial_glow(pm, w * 0.16, h * 0.86, w * 0.56, Rgba(234, 88, 12, 58));
        }
    }
}

fn blend_px(dst: PremultipliedColorU8, sr: u8, sg: u8, sb: u8, sa: u8) -> PremultipliedColorU8 {
    if sa == 0 {
        return dst;
    }
    if sa == 255 {
        return PremultipliedColorU8::from_rgba(sr, sg, sb, 255).unwrap_or(dst);
    }
    let af = sa as f32 / 255.0;
    let inv = 1.0 - af;
    let nr = (sr as f32 * af + dst.red() as f32 * inv)
        .round()
        .clamp(0.0, 255.0) as u8;
    let ng = (sg as f32 * af + dst.green() as f32 * inv)
        .round()
        .clamp(0.0, 255.0) as u8;
    let nb = (sb as f32 * af + dst.blue() as f32 * inv)
        .round()
        .clamp(0.0, 255.0) as u8;
    let na = (sa as f32 + dst.alpha() as f32 * inv)
        .round()
        .clamp(0.0, 255.0) as u8;
    PremultipliedColorU8::from_rgba(nr.min(na), ng.min(na), nb.min(na), na).unwrap_or(dst)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn draw_text(
    pm: &mut Pixmap,
    text: &str,
    family_name: &str,
    x: f32,
    y: f32,
    max_w: f32,
    size: f32,
    lh: f32,
    color: Rgba,
    bold: bool,
    align: Align,
    max_lines: usize,
) -> f32 {
    if text.trim().is_empty() {
        return 0.0;
    }
    let mut guard = CARD_FONTS.lock();
    let CardFontState { fonts, swash, .. } = &mut *guard;

    let buffer = layout(
        fonts,
        text,
        family_name,
        max_w,
        size,
        lh,
        color,
        bold,
        align,
    );
    let pw = pm.width() as i32;
    let ph = pm.height() as i32;
    let pixels = pm.pixels_mut();
    let mut rendered_lines = 0usize;
    let mut max_bottom = 0.0f32;

    for run in buffer.layout_runs() {
        if rendered_lines >= max_lines {
            break;
        }
        rendered_lines += 1;
        max_bottom = (rendered_lines as f32) * lh;
        for glyph in run.glyphs.iter() {
            let physical = glyph.physical((x, y + run.line_y), 1.0);
            let Some(img) = swash.get_image(fonts, physical.cache_key) else {
                continue;
            };
            let gx = physical.x + img.placement.left;
            let gy = physical.y - img.placement.top;
            let gw = img.placement.width as i32;
            let gh = img.placement.height as i32;
            for row in 0..gh {
                let ty = gy + row;
                if ty < 0 || ty >= ph {
                    continue;
                }
                for col in 0..gw {
                    let tx = gx + col;
                    if tx < 0 || tx >= pw {
                        continue;
                    }
                    let idx = (row * gw + col) as usize;
                    let alpha = match img.content {
                        cosmic_text::SwashContent::Mask => img.data[idx],
                        cosmic_text::SwashContent::Color => img.data[idx * 4 + 3],
                        cosmic_text::SwashContent::SubpixelMask => img.data[idx * 3],
                    };
                    if alpha == 0 {
                        continue;
                    }
                    let eff_a = ((alpha as u16 * color.3 as u16) / 255) as u8;
                    let pidx = (ty as usize) * (pw as usize) + (tx as usize);
                    pixels[pidx] = blend_px(pixels[pidx], color.0, color.1, color.2, eff_a);
                }
            }
        }
    }

    max_bottom
}

pub(crate) fn encode_pixmap_png_fast(pm: &Pixmap) -> Result<Vec<u8>> {
    let pixels = pm.pixels();
    let mut rgb = Vec::with_capacity(pixels.len() * 3);
    for px in pixels {
        rgb.push(px.red());
        rgb.push(px.green());
        rgb.push(px.blue());
    }
    let mut out = Vec::with_capacity(180 * 1024);
    let enc = PngEncoder::new_with_quality(&mut out, CompressionType::Fast, FilterType::Sub);
    enc.write_image(&rgb, pm.width(), pm.height(), ExtendedColorType::Rgb8)
        .map_err(|e| anyhow!("编码 PNG 失败：{e}"))?;
    Ok(out)
}

fn layout(
    fonts: &mut FontSystem,
    text: &str,
    family_name: &str,
    max_w: f32,
    size: f32,
    lh: f32,
    color: Rgba,
    bold: bool,
    align: Align,
) -> Buffer {
    let effective = if has_family(fonts.db(), family_name) {
        family_name
    } else {
        FAM_WENKAI
    };
    let attrs = Attrs::new()
        .family(Family::Name(effective))
        // 得意黑内置文件标注为斜体。指定常规体会回退到文楷。
        .style(if effective == FAM_SMILEY {
            cosmic_text::Style::Italic
        } else {
            cosmic_text::Style::Normal
        })
        .weight(if bold {
            Weight::SEMIBOLD
        } else {
            Weight::NORMAL
        })
        .color(color.text());

    let mut buffer = Buffer::new(fonts, Metrics::new(size, lh));
    buffer.set_size(fonts, Some(max_w.max(40.0)), None);
    buffer.set_wrap(fonts, Wrap::WordOrGlyph);
    buffer.set_text(fonts, text, attrs, Shaping::Advanced);
    for line in buffer.lines.iter_mut() {
        line.set_align(Some(align));
    }
    buffer.shape_until_scroll(fonts, false);

    buffer
}

// 先匹配真实字族。下载预览和烧录都拒绝无提示地替换字体。
pub(crate) fn caption_metrics(text: &str, family: &str, width: f32, size: f32, height: f32) -> Option<(usize, f32)> {
    let mut guard = CARD_FONTS.lock();
    if !has_family(guard.fonts.db(), family) {
        return None;
    }
    let buffer = layout(&mut guard.fonts, text, family, width, size, height,
        Rgba(255, 255, 255, 255), false, Align::Center);
    let metrics = buffer.layout_runs().fold((0, 0.0_f32), |(count, widest), run| {
        (count + 1, widest.max(run.line_w))
    });
    Some(metrics)
}

pub(crate) fn lines(text: &str, family: &str, width: f32, size: f32) -> usize {
    if text.is_empty() {
        return 0;
    }
    let mut guard = CARD_FONTS.lock();
    let buffer = layout(
        &mut guard.fonts,
        text,
        family,
        width,
        size,
        size * 1.5,
        Rgba(0, 0, 0, 255),
        false,
        Align::Left,
    );
    buffer.layout_runs().count()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bundled_faces() {
        let mut state = CARD_FONTS.lock();
        let fonts = &mut state.fonts;
        let buf = layout(
            fonts,
            "春风又绿江南岸",
            FAM_WENKAI,
            980.,
            64.,
            96.,
            Rgba(0, 0, 0, 255),
            false,
            Align::Left,
        );
        for run in buf.layout_runs() {
            let face = fonts.db().face(run.glyphs[0].font_id).unwrap();
            assert_eq!(face.families[0].0, FAM_WENKAI);
        }
        // Optional uncached font smoothly falls back to Wenkai without panic
        let fb = layout(
            fonts,
            "落霞与孤鹜齐飞",
            "Missing Font Family",
            980.,
            48.,
            72.,
            Rgba(0, 0, 0, 255),
            false,
            Align::Left,
        );
        assert!(fb.layout_runs().count() > 0);
    }
}
