//! [INPUT]: desktop_process 启动后台工具。读取本地转写、译文和时间校准。download_pairs 匹配停顿。download_font 与 FFmpeg 输出视频。
//! [OUTPUT]: examples 沿用 load 的断句与校时。apply 生成带字幕的 MP4 并按句数报告进度。
//! [POS]: 供 media_export 调用。仅操作本次下载的临时文件，不触发翻译或转写。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::{ERR_CANCELLED, progress::Report, transfer::cancelled};
use crate::state::SipState;
use anyhow::{Context, Result, anyhow, bail, ensure};
use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use subcast_core::{
    align::TimeMap,
    db,
    model::Transcript,
    subexport::{self, Cue, ExportMeta, SubFormat},
    videoclip::{self, VideoMeta},
};
use tokio::io::{AsyncBufReadExt, BufReader};

#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Mode {
    #[default]
    None,
    Soft,
    Burn,
}

#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Content {
    #[default]
    Original,
    Bilingual,
}

pub(super) struct Track {
    mode: Mode,
    face: super::font::Face,
    language: &'static str,
    cues: Vec<Cue>,
}

fn lines(state: &SipState, id: &str) -> Result<(Option<Transcript>, Vec<Option<String>>)> {
    let conn = state.subcast.db.lock();
    let transcript = db::get_transcript(&conn, id)?;
    let zh = db::get_blob(&conn, id, "zh")?
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    Ok((transcript, zh))
}

#[path = "download_pairs.rs"]
mod pairs;

#[derive(Default)]
pub(super) struct Examples {
    pub samples: Vec<serde_json::Value>,
    pub missing: usize,
    pub translated: bool,
    pub english: bool,
}

// 从播放位置起，按时间轮看邻句、长句、首尾和四分点。IPC 最多传十句。
pub(super) fn examples(state: &SipState, id: &str, at: f64) -> Result<Examples> {
    let (t, zh) = lines(state, id)?;
    let Some(t) = t else {
        return Ok(Examples::default());
    };
    let mut cues = timed_cues(state, id, &t, &zh)?;
    if prepare(&mut cues, 0.0).is_err() {
        return Ok(Examples::default());
    }
    let mut out = Examples {
        english: t
            .language
            .split(['-', '_'])
            .next()
            .is_some_and(|s| s.eq_ignore_ascii_case("en")),
        missing: cues.iter().filter(|c| c.zh.is_none()).count(),
        ..Default::default()
    };
    out.translated = out.missing < cues.len();
    let current = cues.partition_point(|c| c.end <= at).min(cues.len() - 1);
    let mut indices = vec![current];
    let eligible = |i: &usize| !out.translated || cues[*i].zh.is_some();
    let ordered = (current..cues.len()).chain(0..current).filter(eligible);
    indices.extend(ordered.take(3));
    if let Some(longest) = (0..cues.len())
        .filter(eligible)
        .max_by_key(|&i| cues[i].orig.len() + cues[i].zh.as_ref().map_or(0, String::len))
    {
        indices.push(longest);
    }
    if let Some(last) = (0..cues.len()).rev().find(eligible) {
        indices.push(last);
        for part in 0..4 {
            let at = cues[last].end * part as f64 / 4.;
            let index = cues.partition_point(|cue| cue.end <= at);
            if let Some(i) = (index..=last).find(eligible) {
                indices.push(i);
            }
        }
    }
    indices.sort_unstable_by_key(|&i| (i < current, i));
    indices.dedup();
    for i in indices {
        let cue = &cues[i];
        out.samples.push(serde_json::json!({
            "startSec":cue.start, "original":cue.orig, "translation":cue.zh,
        }));
    }
    Ok(out)
}

pub(super) fn load(
    state: &SipState,
    id: &str,
    mode: Mode,
    content: Content,
    original_first: bool,
    face: super::font::Face,
) -> Result<Option<Track>> {
    if mode == Mode::None {
        return Ok(None);
    }
    let (t, zh) = lines(state, id)?;
    let t = t.context("本集暂无字幕，请选择不添加字幕")?;
    let mut cues = timed_cues(state, id, &t, &zh)?;
    ensure!(!cues.is_empty(), "没有可用的字幕时间轴");
    if content == Content::Original {
        for cue in &mut cues {
            cue.zh = None;
        }
    } else {
        ensure!(
            cues.iter().any(|c| c.zh.is_some()),
            "本集暂无中文对照，请选择原文字幕"
        );
        // SRT 先写 zh，绘图先画 orig。两种输出都沿用下载窗口的行序。
        if (mode == Mode::Burn) != original_first {
            for cue in &mut cues {
                if let Some(line) = &mut cue.zh {
                    std::mem::swap(&mut cue.orig, line);
                }
            }
        }
    }
    let language = match t.language.split(['-', '_']).next().unwrap_or("") {
        "zh" | "cmn" => "zho",
        "en" => "eng",
        "ja" => "jpn",
        "ko" => "kor",
        "es" => "spa",
        "fr" => "fra",
        "it" => "ita",
        "de" => "deu",
        "ru" => "rus",
        _ => "und",
    };
    Ok(Some(Track {
        mode,
        face,
        language,
        cues,
    }))
}

// 字幕预览、可开关字幕和烧录共用同一时间轴。先保留原文在前的语义顺序。
fn timed_cues(
    state: &SipState,
    id: &str,
    t: &Transcript,
    zh: &[Option<String>],
) -> Result<Vec<Cue>> {
    let mut cues = pairs::build(&t.segments, zh);
    let (map, offset) = {
        let conn = state.subcast.db.lock();
        let map = db::get_blob(&conn, id, "tmap-video")?
            .and_then(|s| serde_json::from_str::<TimeMap>(&s).ok());
        let offset = db::get_blob(&conn, id, "sip-offset")?
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|v| v.is_finite())
            .unwrap_or(0.0);
        (map, offset)
    };
    for c in &mut cues {
        let time = |v| (map.as_ref().map_or(v, |m| m.to_play(v)) + offset).max(0.0);
        c.start = time(c.start);
        c.end = time(c.end);
    }
    Ok(cues)
}

fn prepare(cues: &mut Vec<Cue>, duration: f64) -> Result<()> {
    cues.sort_by(|a, b| a.start.total_cmp(&b.start));
    let mut last = 0.0_f64;
    cues.retain_mut(|c| {
        c.start = c.start.max(last);
        if duration > 0.0 {
            c.end = c.end.min(duration);
        }
        c.orig = c.orig.split_whitespace().collect::<Vec<_>>().join(" ");
        if let Some(z) = c.zh.as_mut() {
            *z = z.split_whitespace().collect::<Vec<_>>().join(" ");
        }
        if !c.start.is_finite() || !c.end.is_finite() || c.end - c.start < 0.05 || c.orig.is_empty()
        {
            return false;
        }
        last = c.end;
        true
    });
    ensure!(!cues.is_empty(), "字幕时间与视频不匹配，请检查时间校准");
    Ok(())
}

// 每句只绘制一张透明字幕条。帧间留白也写入时间轴，防止上一句持续显示。
fn bands(
    dir: &Path,
    cues: &[Cue],
    meta: &VideoMeta,
    family: &str,
    cancel: &AtomicBool,
    progress: tokio::sync::mpsc::Sender<usize>,
) -> Result<()> {
    ensure!(meta.width > 0 && meta.height > 0, "无法读取视频尺寸");
    let band = super::font::Band::for_frame(meta.width, meta.height);
    let mut timing = Vec::with_capacity(cues.len());
    image::RgbaImage::new(band.width, band.height).save(dir.join("blank.png"))?;
    let mut last = std::time::Instant::now();
    for cue in cues {
        ensure!(!cancel.load(Ordering::Relaxed), ERR_CANCELLED);
        let png = band.draw(family, &cue.orig, cue.zh.as_deref())?;
        std::fs::write(dir.join(format!("c{}.png", timing.len())), png)?;
        timing.push((cue.start, cue.end));
        if last.elapsed().as_millis() >= 300 {
            let _ = progress.try_send(timing.len());
            last = std::time::Instant::now();
        }
    }
    let script = videoclip::build_cues_concat_script(&timing, meta.duration);
    std::fs::write(dir.join("captions.ffconcat"), script)?;
    Ok(())
}

pub(super) async fn apply(
    report: Report<'_>,
    input: &Path,
    dir: &Path,
    mut track: Track,
    cancel: Arc<AtomicBool>,
) -> Result<PathBuf> {
    report.stage("captions");
    let data = &report.state.subcast.data;
    let ff = videoclip::ensure_ffmpeg(data, &cancel, |_, _| report.stage("preparing")).await?;
    ensure!(!cancel.load(Ordering::Relaxed), ERR_CANCELLED);
    let meta = videoclip::probe_video_detail(&ff, input, 0.0).await;
    prepare(&mut track.cues, meta.duration)?;
    let output = dir.join("captioned.mp4");
    ensure!(input != output, "不能覆盖原视频");
    let duration = meta.duration;
    let mut args = vec![];
    let burn = track.mode == Mode::Burn;
    if burn {
        report.stage("font");
        let family = tokio::select! {
            _=cancelled(&cancel)=>bail!(ERR_CANCELLED),
            font=track.face.prepare(report.state)=>font?,
        };
        report.stage("drawing");
        let (dir, stopped) = (dir.to_owned(), cancel.clone());
        let w = meta.width;
        let total = track.cues.len();
        let (sender, mut counts) = tokio::sync::mpsc::channel(1);
        let poster = tokio::task::spawn_blocking(move || {
            bands(&dir, &track.cues, &meta, family, &stopped, sender)
        });
        while let Some(done) = counts.recv().await {
            report.drawing(done, total);
        }
        poster.await.context("字幕绘制任务中断")??;
        let filter = format!(
            "[1:v]scale={w}:-2[band];[0:v:0][band]overlay=x=0:y=H*0.95-h:eof_action=pass:repeatlast=0[v]"
        );
        args.extend(
            [
                "-f",
                "concat",
                "-safe",
                "1",
                "-i",
                "captions.ffconcat",
                "-filter_complex",
                &filter,
                "-map",
                "[v]",
                "-map",
                "0:a?",
                "-c:a",
                "copy",
                "-pix_fmt",
                "yuv420p",
            ]
            .map(String::from),
        );
    } else {
        let srt = subexport::render(SubFormat::Srt, &track.cues, &[], &ExportMeta::default());
        tokio::fs::write(dir.join("captions.srt"), srt).await?;
        args.extend(
            [
                "-f",
                "srt",
                "-i",
                "captions.srt",
                "-map",
                "0:V:0",
                "-map",
                "0:a?",
                "-map",
                "1:s:0",
                "-c:v",
                "copy",
                "-c:a",
                "copy",
                "-c:s",
                "mov_text",
                "-metadata:s:s:0",
                &format!("language={}", track.language),
                "-disposition:s:0",
                "default",
            ]
            .map(String::from),
        );
    }
    ensure!(!cancel.load(Ordering::Relaxed), ERR_CANCELLED);
    report.stage(if burn { "burning" } else { "embedding" });
    let hw = burn && videoclip::has_videotoolbox(&ff);
    let params = Encoding {
        ff: &ff,
        input,
        output: &output,
        args: &args,
        burn,
        duration,
    };
    if let Err(err) = params.run(report, hw, &cancel).await {
        if !hw || cancel.load(Ordering::Relaxed) {
            return Err(err);
        }
        params.run(report, false, &cancel).await?;
    }
    Ok(output)
}

struct Encoding<'a> {
    ff: &'a Path,
    input: &'a Path,
    output: &'a Path,
    args: &'a [String],
    burn: bool,
    duration: f64,
}

impl Encoding<'_> {
    async fn run(&self, report: Report<'_>, hw: bool, cancel: &AtomicBool) -> Result<()> {
        let mut cmd = crate::desktop_process::async_command(self.ff);
        cmd.current_dir(self.output.parent().context("缺少临时目录")?)
            .args([
                "-y",
                "-nostdin",
                "-hide_banner",
                "-loglevel",
                "error",
                "-progress",
                "pipe:1",
                "-nostats",
                "-i",
            ])
            .arg(self.input)
            .args(self.args);
        if hw {
            cmd.args(["-c:v", "h264_videotoolbox", "-q:v", "68"]);
        } else if self.burn {
            cmd.args(["-c:v", "libx264", "-preset", "veryfast", "-crf", "18"]);
        }
        cmd.args(["-movflags", "+faststart"]).arg(self.output);
        let mut child = cmd
            .kill_on_drop(true)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .context("无法启动字幕处理")?;
        let mut stream =
            BufReader::new(child.stdout.take().context("无法读取字幕处理进度")?).lines();
        let stderr = child.stderr.take().context("无法读取字幕错误")?;
        let tail = tokio::spawn(async move {
            let mut last = String::new();
            let mut errors = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = errors.next_line().await {
                last = line;
            }
            last
        });
        let stop = cancelled(cancel);
        tokio::pin!(stop);
        let mut eof = false;
        let status = loop {
            tokio::select! {
                line=stream.next_line(),if !eof=>match line? {
                    Some(line)=>if self.burn && self.duration>0.0 {
                        if let Some(t)=line.strip_prefix("out_time_us=").and_then(|v|v.parse::<f64>().ok()) {
                            let p=t / 1e6 / self.duration;
                            if p>=1.0 {report.stage("saving");} else if p>0.0 {report.encode(p);}
                        }
                    },
                    None=>eof=true,
                },
                status=child.wait(), if eof=>break status?,
                _=&mut stop=>{
                    let _=child.kill().await;
                    tail.abort();
                    bail!(ERR_CANCELLED);
                },
            }
        };
        let hint = tail.await.unwrap_or_default();
        if !status.success() {
            return Err(anyhow!(
                "字幕处理失败：{}",
                hint.chars().take(200).collect::<String>()
            ));
        }
        Ok(())
    }
}
