//! [INPUT]: 读取本地单集、字幕和缓存。调用来源解析器及 video_download。
//! [OUTPUT]: 发布完成状态前释放同集下载占用。video_download_options 返回画质、真实字幕样本与缺译条数。start_episode_download 启动任务。
//! [POS]: 串联选源、传输、字幕与提交。发布后在后台缓存原片。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::{
    captions, downloads_dir, file_url_to_path, finalize_download_task,
    progress::Report,
    remove_download_cancel, sanitize_download_stem,
    transfer::{cancelled, publish, stream_http_to_downloads},
    ERR_CANCELLED,
};
use crate::{bilibili, generic_media, local_media, state::SipState, ted};
use anyhow::{anyhow, bail, ensure, Context, Result};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use subcast_core::{asr, db, model::Episode, offline, video_download, videoclip};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Source {
    Audio,
    Local,
    Bili,
    Ted,
    Generic,
    Youtube,
}

impl Source {
    fn of(ep: &Episode) -> Self {
        let Some(id) = ep
            .video_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            return Self::Audio;
        };
        if local_media::strip_local_video_id(id).is_some() || ep.origin == "local" {
            Self::Local
        } else if bilibili::strip_bili_video_id(id).is_some() {
            Self::Bili
        } else if ted::strip_ted_video_id(id).is_some() {
            Self::Ted
        } else if generic_media::strip_generic_video_id(id).is_some() {
            Self::Generic
        } else {
            Self::Youtube
        }
    }

    fn heights(self) -> &'static [u32] {
        match self {
            Self::Youtube => &[480, 720, 1080, 2160],
            Self::Bili => &[480, 720, 1080],
            _ => &[],
        }
    }
}

#[derive(Debug, Default, Clone, Copy, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Options {
    video_max_height: Option<u32>,
    subtitle_mode: captions::Mode,
    subtitle_content: captions::Content,
    original_first: bool,
    subtitle_font: super::font::Face,
}

fn episode(state: &SipState, payload: &Value) -> Result<Episode> {
    let raw = payload
        .get("episodeId")
        .or_else(|| payload.get("id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .context("缺少单集 ID")?;
    let id = crate::media::resolve_episode_id(state, raw)?;
    db::get_episode_resolved(&state.subcast.db.lock(), &id)?.context("未找到该单集")
}

pub fn video_download_options(state: &SipState, payload: &Value) -> Result<Value> {
    let ep = episode(state, payload)?;
    let source = Source::of(&ep);
    let at = payload["playbackSec"].as_f64().unwrap_or_default().max(0.0);
    let subtitles = captions::examples(state, &ep.id, at)?;
    Ok(json!({
        "qualityCaps":source.heights(),
        "hasSubtitles":!subtitles.samples.is_empty(),
        "hasTranslation":subtitles.translated,
        "captionSamples":subtitles.samples,
        "missingTranslations":subtitles.missing,
        "englishOriginal":subtitles.english,
    }))
}

pub fn start_episode_download(state: &Arc<SipState>, payload: &Value) -> Result<Value> {
    let ep = episode(state, payload)?;
    let source = Source::of(&ep);
    let opts: Options = serde_json::from_value(payload.clone()).context("无法读取下载选项")?;
    if let Some(h) = opts.video_max_height {
        ensure!(source.heights().contains(&h), "该来源不支持所选的画质上限");
    }
    ensure!(
        source != Source::Audio || opts.subtitle_mode == captions::Mode::None,
        "音频不能添加视频字幕"
    );
    let dest = downloads_dir(state);
    std::fs::create_dir_all(&dest)
        .with_context(|| format!("无法创建下载目录：{}", dest.display()))?;
    let stem = sanitize_download_stem(
        Some(&ep.title),
        if source == Source::Audio {
            "sip-audio"
        } else {
            "sip-video"
        },
    );
    let id = format!("media-dl:{}", ep.id);
    if state.tasks.lock().get(&id).is_some_and(|t| !t.done) {
        return Ok(json!({"taskId":id,"alreadyRunning":true}));
    }
    let Some(cancel) = super::try_register_cancel(&id) else {
        return Ok(json!({"taskId":id,"alreadyRunning":true}));
    };
    Report {
        state,
        task_id: &id,
        stem: &stem,
    }
    .stage("connecting");
    let (st, tid) = (state.clone(), id.clone());
    state.rt.spawn(async move {
        let report = Report {
            state: &st,
            task_id: &tid,
            stem: &stem,
        };
        let result = save(report, &ep, &dest, opts, cancel.clone()).await;
        let result = if result.is_err() && cancel.load(Ordering::Relaxed) {
            Err(anyhow!(ERR_CANCELLED))
        } else {
            result
        };
        // 任务行仍显示进行中时释放占用，完成后可立即换字幕模式再次导出。
        remove_download_cancel(&tid);
        finalize_download_task(&st, &tid, result);
    });
    Ok(json!({"taskId":id,"started":true}))
}

// 已有副本只用于自动画质。手动指定上限时重新从来源选轨。
fn cached(
    state: &SipState,
    ep: &Episode,
    source: Source,
    opts: Options,
) -> Result<Option<PathBuf>> {
    let data = &state.subcast.data;
    if source == Source::Local || ep.origin == "local" {
        return local_media::resolve_local_file_path(&state.subcast.db.lock(), data, ep)
            .map(Some)
            .context("找不到原文件，请重新关联");
    }
    if source == Source::Audio {
        return Ok(offline::find(data, &ep.id).map(|s| PathBuf::from(s.path)));
    }
    if opts.video_max_height.is_some() {
        return Ok(None);
    }
    let vid = ep.video_id.as_deref().unwrap_or_default();
    if let Some(id) = generic_media::strip_generic_video_id(vid) {
        let file = data.join("generic-cache").join(format!("{id}.mp4"));
        if file.is_file() {
            return Ok(Some(file));
        }
    }
    Ok(offline::find_local_video(data, Some(&ep.id), vid))
}

async fn save(
    report: Report<'_>,
    ep: &Episode,
    dest: &Path,
    opts: Options,
    cancel: Arc<AtomicBool>,
) -> Result<(PathBuf, u64)> {
    let source = Source::of(ep);
    let state = report.state;
    let captions = captions::load(
        state,
        &ep.id,
        opts.subtitle_mode,
        opts.subtitle_content,
        opts.original_first,
        opts.subtitle_font,
    )?;
    let local = cached(state, ep, source, opts)?;
    let work = tempfile::Builder::new()
        .prefix(".sip-video-")
        .tempdir_in(dest)?;
    let dir = work.path();
    let input = if let Some(path) = local {
        path
    } else {
        fetch(
            report,
            ep,
            source,
            opts.video_max_height.unwrap_or(1080),
            dir,
            cancel.clone(),
        )
        .await?
    };
    ensure!(!cancel.load(Ordering::Relaxed), ERR_CANCELLED);
    let output =
        if let Some(track) = captions {
            captions::apply(report, &input, dir, track, cancel.clone()).await?
        } else if input.parent() == Some(dir) {
            input.clone()
        } else {
            report.stage("saving");
            let ext = input.extension().and_then(|ext| ext.to_str()).unwrap_or(
                if source == Source::Audio {
                    "mp3"
                } else {
                    "mp4"
                },
            );
            let path = dir.join(format!("copy.{ext}"));
            tokio::select! {
                _=cancelled(&cancel)=>bail!(ERR_CANCELLED),
                res=tokio::fs::copy(&input,&path)=>{res.context("无法复制本地文件")?;}
            }
            path
        };
    report.stage("saving");
    let size = tokio::fs::metadata(&output).await?.len();
    ensure!(size > 0, "下载内容为空");
    ensure!(!cancel.load(Ordering::Relaxed), ERR_CANCELLED);
    let ext = output
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("mp4")
        .to_ascii_lowercase();
    // 在发布前持有原片句柄。用户改名或移走成品不会影响后台缓存。
    let cache = if source == Source::Youtube
        && opts.video_max_height.is_none()
        && input.parent() == Some(dir)
        && Path::new(&ep.id).file_name() == Some(ep.id.as_ref())
    {
        tokio::fs::File::open(&input).await.ok()
    } else {
        None
    };
    ensure!(!cancel.load(Ordering::Relaxed), ERR_CANCELLED);
    let path = publish(
        tempfile::TempPath::try_from_path(&output)?,
        dest,
        report.stem,
        &ext,
    )?;
    if let Some(raw) = cache {
        let (dir, id) = (offline::dir(&state.subcast.data), ep.id.clone());
        state.rt.spawn(async move {
            let _ = remember_original(raw, &dir, &id).await;
        });
    }
    Ok((path, size))
}

async fn remember_original(raw: tokio::fs::File, dir: &Path, id: &str) -> Result<()> {
    let dest = dir.join(format!("{id}.mp4"));
    if dest.exists() {
        return Ok(());
    }
    tokio::fs::create_dir_all(dir).await?;
    let (file, tmp) = tempfile::Builder::new()
        .prefix(".sip-cache-")
        .tempfile_in(dir)?
        .into_parts();
    let mut reader = tokio::io::BufReader::with_capacity(512 * 1024, raw);
    let mut writer = tokio::fs::File::from_std(file);
    tokio::io::copy_buf(&mut reader, &mut writer).await?;
    tokio::io::AsyncWriteExt::flush(&mut writer).await?;
    drop(writer);
    tmp.persist_noclobber(dest)?;
    Ok(())
}

async fn fetch(
    report: Report<'_>,
    ep: &Episode,
    source: Source,
    height: u32,
    dir: &Path,
    cancel: Arc<AtomicBool>,
) -> Result<PathBuf> {
    let state = report.state;
    let vid = ep.video_id.as_deref().unwrap_or_default().trim();
    if source == Source::Youtube {
        let data = &state.subcast.data;
        let ffmpeg = videoclip::ensure_ffmpeg(data, &cancel, |_, _| report.stage("preparing"))
            .await
            .ok();
        ensure!(!cancel.load(Ordering::Relaxed), ERR_CANCELLED);
        report.stage("resolving");
        return asr::with_ytdlp(data, |bin| {
            let cancel = cancel.clone();
            let ff = ffmpeg.as_deref();
            async move {
                video_download::download_tracked(&bin, ff, vid, height, dir, cancel, |event| {
                    report.track(event)
                })
                .await
            }
        })
        .await;
    }
    let link = ep.link.as_deref();
    let resolve = async {
        let (resolved, referer) = match source {
            Source::Audio => (json!({"url":ep.audio_url}), link),
            Source::Bili => (
                bilibili::resolve_download_stream(state, vid, height).await?,
                Some("https://www.bilibili.com/"),
            ),
            Source::Ted => (
                ted::resolve_video_stream(state, vid, Some("mp4")).await?,
                Some("https://www.ted.com/"),
            ),
            Source::Generic => (
                generic_media::resolve_generic_stream(state, vid, false).await?,
                link,
            ),
            _ => bail!("找不到可用片源"),
        };
        let url = resolved
            .get("url")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .context("未能解析下载地址")?;
        Ok::<_, anyhow::Error>((url.to_owned(), referer))
    };
    let (url, referer) = tokio::select! {
        _=cancelled(&cancel)=>bail!(ERR_CANCELLED),
        res=resolve=>res?,
    };
    if let Some(path) = file_url_to_path(&url) {
        return Ok(path);
    }
    let kind = if source == Source::Audio {
        "audio"
    } else {
        "video"
    };
    let (path, _) = stream_http_to_downloads(
        state,
        &url,
        kind,
        dir,
        "source",
        referer,
        cancel,
        Some(report.task_id),
    )
    .await?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cache_follows_the_original_handle_and_does_not_overwrite() -> Result<()> {
        let root = tempfile::tempdir()?;
        let original = root.path().join("video.mp4");
        let data = root.path().join("downloads");
        std::fs::write(&original, b"original")?;
        let input = tokio::fs::File::open(&original).await?;
        std::fs::rename(&original, root.path().join("moved.mp4"))?;
        std::fs::write(&original, b"edited")?;
        remember_original(input, &data, "clip").await?;
        remember_original(tokio::fs::File::open(&original).await?, &data, "clip").await?;
        assert_eq!(std::fs::read(data.join("clip.mp4"))?, b"original");
        assert_eq!(std::fs::read_dir(data)?.count(), 1);
        Ok(())
    }
}
