//! [INPUT]: HTTP、yt-dlp、字幕画布和 FFmpeg 提交实际字节、句数和编码时间。
//! [OUTPUT]: DownloadDetails 供任务列表读取。Report 在每次阶段改变时立即提交。
//! [POS]: 仅写入进行中的下载。media_save 在文件发布后写入终态。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::state::{SipState, TaskStatus};
use serde::{Deserialize, Serialize};
use subcast_core::video_download::{Phase, VideoProgress};

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadDetails {
    pub title: String,
    pub started_at: i64,
    pub received_bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speed_bps: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub caption_progress: Option<(usize, usize)>,
}

#[derive(Clone, Copy)]
pub(super) struct Report<'a> {
    pub state: &'a SipState,
    pub task_id: &'a str,
    pub stem: &'a str,
}

impl Report<'_> {
    pub fn stage(self, stage: &str) {
        self.write(stage, None, None, None, None, None)
    }

    pub fn drawing(self, done: usize, total: usize) {
        let mut tasks = self.state.tasks.lock();
        if let Some(task) = tasks
            .get_mut(self.task_id)
            .filter(|t| !t.done && t.stage == "drawing")
        {
            if let Some(details) = &mut task.download {
                details.caption_progress = Some((done, total));
                task.updated_at = chrono::Utc::now().timestamp_millis();
            }
        }
    }

    pub fn encode(self, ratio: f64) {
        self.write("burning", None, None, None, None, Some(ratio))
    }

    pub fn bytes(self, kind: &str, received: u64, total: Option<u64>) {
        let stage = match kind {
            "remuxing" => "remuxing",
            "audio" => "audio",
            _ => "downloading",
        };
        self.write(stage, Some(received), total, None, None, None)
    }

    pub fn track(self, event: VideoProgress) {
        let stage = match event.phase {
            Phase::Video => "video",
            Phase::Audio => "soundtrack",
            Phase::Merging => "merging",
            Phase::Saving => "saving",
        };
        self.write(
            stage,
            Some(event.received),
            event.total,
            event.speed,
            event.height,
            None,
        )
    }

    // 传输进度和编码进度分开计量。提交成功之前不发出 100%。
    fn write(
        self,
        stage: &str,
        received: Option<u64>,
        total: Option<u64>,
        speed: Option<f64>,
        height: Option<u32>,
        encoding: Option<f64>,
    ) {
        let now = chrono::Utc::now().timestamp_millis();
        let mut tasks = self.state.tasks.lock();
        let old = tasks.get(self.task_id).filter(|t| !t.done);
        let same = old.filter(|t| t.stage == stage);
        if same.is_some_and(|t| now - t.updated_at < 180)
            && total.is_none_or(|n| Some(n) != received)
        {
            return;
        }
        let previous = old.and_then(|t| t.download.as_ref());
        let mut details = DownloadDetails {
            title: previous.map_or_else(|| self.stem.to_owned(), |p| p.title.clone()),
            started_at: previous.map_or(now, |p| p.started_at),
            received_bytes: received.unwrap_or_default(),
            total_bytes: total.filter(|&t| t > 0 && t >= received.unwrap_or_default()),
            height: height.or_else(|| previous.and_then(|p| p.height)),
            ..Default::default()
        };
        let transfer = matches!(stage, "audio" | "downloading" | "video" | "soundtrack");
        let ratio = if transfer {
            details.speed_bps = speed.or_else(|| {
                let prior = previous?;
                sample_speed(prior, received?, now - same?.updated_at)
            });
            details
                .total_bytes
                .map(|n| details.received_bytes as f64 / n as f64)
        } else {
            encoding
        };
        let progress = ratio.filter(|p| (0.0..1.0).contains(p)).unwrap_or(0.0);
        let key = self.task_id.to_owned();
        tasks.insert(
            key.clone(),
            TaskStatus {
                id: key,
                kind: "media-download".into(),
                stage: stage.into(),
                progress,
                message: details.title.clone(),
                download: Some(details),
                done: false,
                error: None,
                updated_at: now,
                artifact_path: None,
            },
        );
    }
}

fn sample_speed(prior: &DownloadDetails, bytes: u64, ms: i64) -> Option<f64> {
    if !(150..=4500).contains(&ms) || bytes <= prior.received_bytes {
        return None;
    }
    let rate = (bytes - prior.received_bytes) as f64 * 1000.0 / ms as f64;
    Some(
        prior
            .speed_bps
            .map_or(rate, |last| 0.65 * last + 0.35 * rate),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rate_smoothing_drops_stalled_or_restarted_samples() {
        let prior = DownloadDetails {
            received_bytes: 2000,
            speed_bps: Some(200.0),
            ..Default::default()
        };
        assert_eq!(sample_speed(&prior, 2200, 500), Some(270.0));
        assert_eq!(sample_speed(&prior, 2200, 5500), None);
        assert_eq!(sample_speed(&prior, 10, 300), None);
        assert_eq!(sample_speed(&prior, 2000, 300), None);
    }
}
