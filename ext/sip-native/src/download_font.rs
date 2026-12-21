//! [INPUT]: font_assets 缓存内置字库。card_art 按实际字族测量并绘图。
//! [OUTPUT]: Face 验证选字。Band 为下载预览与烧录输出透明 PNG。
//! [POS]: media_save 的本机字幕绘制层。每个任务独立选字，不修改全局阅读字体。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{
    card_art::{self, Rgba},
    font_assets,
    state::SipState,
};
use anyhow::{ensure, Context, Result};
use base64::Engine;
use cosmic_text::Align;
use serde::Deserialize;
use serde_json::{json, Value};
use tiny_skia::Pixmap;

#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Face {
    #[default]
    Sans,
    Serif,
    Wenkai,
}

impl Face {
    fn name(self) -> (&'static str, &'static str) {
        match self {
            Self::Sans => ("sans", card_art::FAM_SANS),
            Self::Serif => ("serif", card_art::FAM_SERIF),
            Self::Wenkai => ("wenkai", card_art::FAM_WENKAI),
        }
    }

    pub async fn prepare(self, state: &SipState) -> Result<&'static str> {
        let (key, family) = self.name();
        if self != Self::Wenkai {
            let (path, _) = font_assets::ensure_font(&state.data_dir, &state.http(), key).await?;
            card_art::load_cached_font_into_system(&path);
        }
        card_art::caption_metrics("汉字 ABC 123", family, 600., 30., 40.)
            .context("字幕字体不可用，请更换字体")?;
        Ok(family)
    }
}

pub(super) struct Band {
    pub width: u32,
    pub height: u32,
    size: f32,
}

impl Band {
    pub fn for_frame(width: u32, height: u32) -> Self {
        let w = width.clamp(1280, 2560);
        let short = (height as f32 * w as f32 / width.max(1) as f32).min(w as f32);
        let size = (short * 0.049).clamp(20., 80.);
        Self {
            width: w,
            height: ((size * 3.25).ceil() as u32) * 2,
            size,
        }
    }

    pub fn draw(&self, family: &str, primary: &str, secondary: Option<&str>) -> Result<Vec<u8>> {
        let mut pm = Pixmap::new(self.width, self.height).context("无法初始化字幕画布")?;
        let w = self.width as f32;
        let h = self.height as f32;
        let text_width = (w * 0.9).floor();
        let second = secondary
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("");
        let mut size = self.size;
        // 测量和绘制复用相同字族、行距和字重。长句缩放，保证双语行完整。
        let layout = loop {
            let mut rows = Vec::with_capacity(2);
            let mut height = 0.0;
            let mut width = 0.0_f32;
            for (text, scale, color) in [
                (primary.trim(), 1.0, Rgba(255, 255, 255, 255)),
                (second, 0.88, Rgba(237, 242, 250, 255)),
            ] {
                if text.is_empty() {
                    continue;
                }
                let font_size = (size * scale).round();
                let lh = (font_size * 1.32).ceil();
                let (lines, max_width) =
                    card_art::caption_metrics(text, family, text_width, font_size, lh)
                        .context("未找到所选字幕字体")?;
                rows.push((text, font_size, lh, color, lines));
                width = width.max(max_width);
                height += lines as f32 * lh;
            }
            ensure!(!rows.is_empty(), "字幕内容为空");
            let gap = if rows.len() == 2 {
                (size * 0.12).round()
            } else {
                0.
            };
            height += gap;
            if height + size * 0.55 <= h {
                break (rows, gap, width, height);
            }
            ensure!(size > 9., "字幕过长，请先拆分这句字幕");
            size = (size * 0.91).floor();
        };
        let (rows, gap, width, content_height) = layout;
        let box_width = (width + size * 1.3).ceil().min(w);
        let box_height = (content_height + size * 0.52).ceil().min(h);
        let top = (h - box_height).floor();
        card_art::fill_rrect(
            &mut pm,
            ((w - box_width) / 2.).round(),
            top,
            box_width,
            box_height,
            size * 0.24,
            Rgba(9, 13, 21, 207),
        );
        let mut y = top + ((box_height - content_height) / 2.).round();
        for (text, font_size, lh, color, lines) in rows {
            let used = card_art::draw_text(
                &mut pm,
                text,
                family,
                ((w - text_width) / 2.).round(),
                y,
                text_width,
                font_size,
                lh,
                color,
                false,
                Align::Center,
                lines,
            );
            y += used + gap;
        }
        Ok(pm.encode_png()?)
    }
}

pub async fn preview(state: &SipState, payload: &Value) -> Result<Value> {
    let face: Face =
        serde_json::from_value(payload["subtitleFont"].clone()).context("无效的字幕字体")?;
    let (key, _) = face.name();
    if face != Face::Wenkai
        && font_assets::cached_path(&state.data_dir, key).is_none()
        && payload["fetch"].as_bool() != Some(true)
    {
        return Ok(json!({"needsDownload":true}));
    }
    let family = face.prepare(state).await?;
    let text = payload["text"]
        .as_str()
        .unwrap_or("思源 · Sip 2026")
        .chars()
        .take(42)
        .collect::<String>();
    let band = Band {
        width: 880,
        height: 72,
        size: 38.,
    };
    let png = band.draw(family, &text, None)?;
    let url = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(png)
    );
    Ok(json!({"dataUrl":url,"family":family}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn offline_preview_never_silently_substitutes() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let state = crate::test_state::make_test_state(dir.path());
        let missing = state
            .rt
            .block_on(preview(&state, &json!({"subtitleFont":"sans"})))?;
        assert_eq!(missing["needsDownload"], true);
        let bundled = state
            .rt
            .block_on(preview(&state, &json!({"subtitleFont":"wenkai"})))?;
        assert_eq!(bundled["family"], card_art::FAM_WENKAI);
        assert!(bundled["dataUrl"]
            .as_str()
            .unwrap()
            .starts_with("data:image/png;base64,"));
        assert!(state
            .rt
            .block_on(preview(&state, &json!({"subtitleFont":"invalid"})))
            .is_err());
        Ok(())
    }

    #[test]
    fn readable_multiline_bands() -> Result<()> {
        for (w, h) in [(640, 360), (1920, 1080), (1080, 1920), (3840, 2160)] {
            let band = Band::for_frame(w, h);
            let png = band.draw(
                card_art::FAM_WENKAI,
                "世界很大，值得慢慢读。2026 · 你好！",
                Some("The world is worth reading, one story at a time."),
            )?;
            let image = image::load_from_memory(&png)?.to_rgba8();
            assert_eq!(image.dimensions(), (band.width, band.height));
            assert!(image.pixels().any(|c| c[3] == 0));
            assert!(image.pixels().any(|c| c[3] > 225 && c[0] > 215));
        }
        Ok(())
    }
}
