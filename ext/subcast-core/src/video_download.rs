//! [INPUT]: 使用 asr 的下载器环境。读取 yt-dlp 格式计划与逐轨字节。
//! [OUTPUT]: download_tracked 返回合成文件与阶段事件。旧接口保留比例回调。
//! [POS]: 离线缓存与导出共用此处的画质上限和进度算法。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::asr::{spawn_ytdlp_stderr_tail, warm_ytdlp, with_bot_fallback, ytdlp_command};
use anyhow::{anyhow, bail, Context, Result};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, BufReader};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    Video,
    Audio,
    Merging,
    Saving,
}

#[derive(Debug, Clone, Copy)]
pub struct VideoProgress {
    pub phase: Phase,
    pub received: u64,
    pub total: Option<u64>,
    pub speed: Option<f64>,
    pub height: Option<u32>,
}

impl VideoProgress {
    pub fn ratio(self) -> Option<f64> {
        self.total
            .filter(|&n| n > 0 && self.received <= n)
            .map(|n| self.received as f64 / n as f64)
    }
}

// 总量只纳入确切字节数。估算值随分片变化，直接展示会导致进度倒退。
#[derive(Default)]
struct Track {
    id: String,
    size: Option<u64>,
    received: u64,
    done: bool,
}

#[derive(Default)]
struct Transfer {
    tracks: Vec<Track>,
    height: Option<u32>,
    planned: bool,
}

fn height(v: &Value) -> Option<u32> {
    u32::try_from(v["height"].as_u64()?).ok().filter(|h| *h > 0)
}

impl Transfer {
    fn event(&mut self, line: &str) -> Option<VideoProgress> {
        if let Some(payload) = line.strip_prefix("SIP_PLAN ") {
            let plan: Vec<Value> = serde_json::from_str(payload).ok()?;
            *self = Self {
                planned: true,
                ..Default::default()
            };
            for format in plan {
                self.height = self.height.or_else(|| height(&format));
                self.tracks.push(Track {
                    id: format["format_id"].as_str()?.to_string(),
                    size: format["filesize"].as_u64().filter(|&n| n > 0),
                    ..Default::default()
                });
            }
            return None;
        }
        let event: Value = serde_json::from_str(line.strip_prefix("SIP_BYTES ")?).ok()?;
        let (info, data) = (&event["info"], &event["data"]);
        let id = info["format_id"].as_str()?;
        let finished = data["status"] == "finished";
        if !finished && data["status"] != "downloading" {
            return None;
        }
        let audio = info["vcodec"] == "none";
        self.height = self.height.or_else(|| height(info));
        // 单文件的 requested_formats 为空。丢失分轨计划时仍可显示字节和速度。
        let index = self
            .tracks
            .iter()
            .position(|t| t.id == id)
            .unwrap_or_else(|| {
                if !self.tracks.is_empty() || audio || info["acodec"] == "none" {
                    self.planned = false;
                }
                self.tracks.push(Track {
                    id: id.into(),
                    ..Default::default()
                });
                self.tracks.len() - 1
            });
        let track = &mut self.tracks[index];
        if track.done {
            return None;
        }
        let actual = data["total_bytes"].as_u64().filter(|&n| n > 0);
        let received = data["downloaded_bytes"]
            .as_u64()
            .or_else(|| finished.then_some(actual.or(track.size)).flatten())?;
        if received < track.received && !finished {
            return None;
        }
        track.received = received;
        track.done = finished;
        track.size = if finished {
            Some(received)
        } else {
            actual.or(track.size)
        };
        let received = self
            .tracks
            .iter()
            .try_fold(0u64, |sum, t| sum.checked_add(t.received))?;
        let total = self
            .tracks
            .iter()
            .try_fold(0u64, |sum, t| sum.checked_add(t.size?))
            .filter(|&n| self.planned && n > 0 && n >= received);
        let phase = if self.tracks.iter().all(|t| t.done) {
            if self.tracks.len() > 1 {
                Phase::Merging
            } else {
                Phase::Saving
            }
        } else if audio || finished {
            Phase::Audio
        } else {
            Phase::Video
        };
        let speed = data["speed"]
            .as_f64()
            .filter(|n| !finished && n.is_finite() && *n > 0.0);
        Some(VideoProgress {
            phase,
            received,
            total,
            speed,
            height: self.height,
        })
    }
}

pub async fn youtube_video(
    ytdlp: &Path,
    ffmpeg: Option<&Path>,
    video_id: &str,
    dir: &Path,
    cancel: Arc<AtomicBool>,
    progress: impl Fn(f64),
) -> Result<PathBuf> {
    youtube_video_max(ytdlp, ffmpeg, video_id, 720, dir, cancel, progress).await
}

pub async fn youtube_video_max(
    ytdlp: &Path,
    ffmpeg: Option<&Path>,
    video_id: &str,
    max_h: u32,
    dir: &Path,
    cancel: Arc<AtomicBool>,
    progress: impl Fn(f64),
) -> Result<PathBuf> {
    download_tracked(ytdlp, ffmpeg, video_id, max_h, dir, cancel, |event| {
        if let Some(p) = event.ratio().filter(|&n| n < 1.0) {
            progress(p);
        }
    })
    .await
}

pub async fn download_tracked(
    ytdlp: &Path,
    ffmpeg: Option<&Path>,
    video_id: &str,
    max_h: u32,
    dir: &Path,
    cancel: Arc<AtomicBool>,
    progress: impl Fn(VideoProgress),
) -> Result<PathBuf> {
    if video_id.is_empty()
        || !video_id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
    {
        bail!("无效的视频编号");
    }
    tokio::fs::create_dir_all(dir).await?;
    warm_ytdlp(ytdlp).await;
    with_bot_fallback(|extra| {
        let (cancel, report) = (cancel.clone(), &progress);
        async move {
            let mut cmd = ytdlp_command(ytdlp);
            cmd.args(extra)
                .arg(format!("https://www.youtube.com/watch?v={video_id}"));
            collect(cmd, ffmpeg, video_id, max_h, dir, cancel, report).await
        }
    })
    .await
}

fn selector(max_h: u32, merge: bool) -> String {
    let h = max_h.clamp(360, 2160);
    let single = format!("best[height<={h}][ext=mp4]");
    if !merge {
        return single;
    }
    // 优先同画质下兼容本机播放器的 H.264/AAC。高清源允许其他 MP4 视频编码。
    format!("bestvideo[height<={h}][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<={h}][ext=mp4]+bestaudio/{single}")
}

async fn collect(
    mut cmd: tokio::process::Command,
    ffmpeg: Option<&Path>,
    id: &str,
    max_h: u32,
    dir: &Path,
    cancel: Arc<AtomicBool>,
    progress: impl Fn(VideoProgress),
) -> Result<PathBuf> {
    if cancel.load(Ordering::Relaxed) {
        bail!("已取消");
    }
    if let Some(ff) = ffmpeg {
        cmd.args([
            "--merge-output-format",
            "mp4",
            "--postprocessor-args",
            "ffmpeg:-movflags +faststart",
            "--ffmpeg-location",
        ])
        .arg(ff);
    }
    cmd.args(["-f", &selector(max_h, ffmpeg.is_some()), "-S", "res,vcodec:h264",
        "--no-playlist", "--no-simulate", "--newline", "--progress",
        "--print", "before_dl:SIP_PLAN %(requested_formats.:.{format_id,filesize,height})j",
        "--progress-template", r#"download:SIP_BYTES {"info":%(info.{format_id,vcodec,acodec,height})j,"data":%(progress.{status,downloaded_bytes,total_bytes,speed})j}"#,
        "-o"]).arg(dir.join(format!("{id}.%(ext)s")));
    let mut child = cmd
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .context("无法启动 yt-dlp")?;
    let tail = spawn_ytdlp_stderr_tail(child.stderr.take());
    let mut stdout = BufReader::new(child.stdout.take().context("无法读取下载进度")?).lines();
    let mut transfer = Transfer::default();
    let mut tick = tokio::time::interval(Duration::from_millis(150));
    let mut eof = false;
    let status = loop {
        tokio::select! {
            line = stdout.next_line(), if !eof => match line? {
                Some(line) => if let Some(event) = transfer.event(&line) { progress(event); },
                None => eof = true,
            },
            status = child.wait(), if eof => break status?,
            _ = tick.tick() => if cancel.load(Ordering::Relaxed) {
                let _ = child.kill().await;
                tail.abort();
                bail!("已取消");
            },
        }
    };
    let last = tail.await.unwrap_or_default();
    if cancel.load(Ordering::Relaxed) {
        bail!("已取消");
    }
    if !status.success() {
        bail!(
            "下载 YouTube 视频失败：{}",
            last.chars().take(200).collect::<String>()
        );
    }
    let output = dir.join(format!("{id}.mp4"));
    if !tokio::fs::metadata(&output)
        .await
        .is_ok_and(|m| m.is_file() && m.len() > 0)
    {
        return Err(anyhow!("没有找到完整的 MP4 文件"));
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn track(id: &str, got: u64, size: Option<u64>, finished: bool) -> String {
        let data = serde_json::json!({
            "info":{"format_id":id, "vcodec":if id == "a" {"none"} else {"avc1"}, "acodec": "mp4a", "height":720},
            "data":{"status": if finished { "finished" } else {"downloading"},
                    "downloaded_bytes":got, "total_bytes":size, "total_bytes_estimate": 120, "speed":17}
        });
        format!("SIP_BYTES {data}")
    }

    #[test]
    fn unequal_tracks_and_repeated_notifications() {
        let mut t = Transfer::default();
        t.event(r#"SIP_PLAN [{"format_id":"v","filesize":10},{"format_id":"a","filesize":90}]"#);
        let first = t.event(&track("v", 10, Some(10), true)).unwrap();
        assert_eq!(first.ratio(), Some(0.1));
        assert_eq!(first.phase, Phase::Audio);
        assert!(t.event(&track("v", 10, Some(10), true)).is_none());
        let sound = t.event(&track("a", 42, Some(90), false)).unwrap();
        assert_eq!(sound.ratio(), Some(0.52));
        assert_eq!(sound.speed, Some(17.0));
        assert!(t.event(&track("a", 4, Some(90), false)).is_none());
        let done = t.event(&track("a", 90, None, true)).unwrap();
        assert_eq!(done.phase, Phase::Merging);
        assert_eq!(done.received, 100);
        assert_eq!(done.speed, None);
    }

    #[test]
    fn no_estimates_or_partial_totals() {
        let mut t = Transfer::default();
        t.event(r#"SIP_PLAN [{"format_id":"v","filesize":10},{"format_id":"a"}]"#);
        assert_eq!(
            t.event(&track("v", 10, Some(10), true)).unwrap().total,
            None
        );
        assert_eq!(t.event(&track("a", 20, None, false)).unwrap().total, None);
        assert_eq!(
            t.event(&track("a", 30, Some(90), false)).unwrap().ratio(),
            Some(0.4)
        );
        assert!(t.event("[download] 90%").is_none());
        assert!(t.event("SIP_BYTES malformed").is_none());
        t.event("SIP_PLAN []");
        assert_eq!(t.event(&track("v", 1, None, false)).unwrap().total, None);
        assert_eq!(
            t.event(&track("v", 2, Some(8), false)).unwrap().ratio(),
            Some(0.25)
        );
        assert_eq!(
            t.event(&track("v", 8, Some(8), true)).unwrap().phase,
            Phase::Saving
        );
    }

    #[test]
    fn quality_fallbacks_obey_cap() {
        for cap in [240, 480, 720, 1080, 2160, 4320] {
            for merge in [true, false] {
                let fmt = selector(cap, merge);
                assert!(fmt
                    .split('/')
                    .all(|s| s.contains(&format!("[height<={}]", cap.clamp(360, 2160)))));
            }
        }
    }

    // 只接收测试目录内指向回环地址的合成流。
    #[tokio::test]
    #[ignore = "需要本机 FFmpeg、yt-dlp 和回环媒体夹具"]
    async fn local_transfer() {
        let root = PathBuf::from(std::env::var_os("SIP_VIDEO_FIXTURES").unwrap());
        for scenario in ["separate", "single", "cancel"] {
            let dir = tempfile::tempdir().unwrap();
            let fixture = root.join(if scenario == "single" {
                "single.json"
            } else {
                "separate.json"
            });
            let plan: Value = serde_json::from_slice(&std::fs::read(&fixture).unwrap()).unwrap();
            assert!(plan["formats"]
                .as_array()
                .unwrap()
                .iter()
                .all(|f| f["url"].as_str().unwrap().starts_with("http://127.0.0.1:")));
            let mut cmd = tokio::process::Command::new("yt-dlp");
            cmd.args(["--ignore-config", "--proxy", "", "--load-info-json"])
                .arg(fixture);
            let cancel = Arc::new(AtomicBool::new(false));
            let log = std::sync::Mutex::new(vec![]);
            let result = collect(
                cmd,
                Some(Path::new(&std::env::var("FFMPEG").unwrap())),
                "local",
                720,
                dir.path(),
                cancel.clone(),
                |e| {
                    if scenario == "cancel" && e.phase == Phase::Audio {
                        cancel.store(true, Ordering::Relaxed);
                    }
                    log.lock().unwrap().push(e);
                },
            )
            .await;
            let log = log.into_inner().unwrap();
            println!("{scenario} {log:?}");
            if scenario == "cancel" {
                assert!(result.unwrap_err().to_string().contains("已取消"));
                assert!(!dir.path().join("local.mp4").is_file());
            } else {
                assert!(result.unwrap().is_file());
                assert!(log.windows(2).all(|p| p[0].received <= p[1].received));
                assert_eq!(
                    log.last().unwrap().phase,
                    if scenario == "single" {
                        Phase::Saving
                    } else {
                        Phase::Merging
                    }
                );
                if scenario == "separate" {
                    assert!(
                        log.iter()
                            .find(|v| v.phase == Phase::Audio)
                            .unwrap()
                            .ratio()
                            .unwrap()
                            < 0.2
                    );
                }
            }
        }
    }
}
