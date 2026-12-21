/**
 * [INPUT]: windows_webview 提供隔离的 WebView2。video_webkit 提供编码器和时间轴错误。
 * [OUTPUT]: audit_stage_html 返回脚本预检并生成选帧图。render_stage_to_mp4 写入封面和成片。
 * [POS]: 仅载入离线素材。锁定像素比例并按配音时刻采样。直接传输无损 PNG。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use super::*;
use crate::windows_webview::{Config, Page, on_sta, wait};
use anyhow::ensure;
use std::{fs, io::Write, sync::mpsc};
use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
use windows::core::HSTRING;

const POLICY: &str = r#"<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:">"#;

// 仅复制渲染用的图片和字体。任务目录中的原稿、配音和生成记录不进入浏览器。
fn isolated_stage(html: &Path, folder: &Path) -> Result<tempfile::TempDir> {
    let dir = tempfile::tempdir()?;
    let raw = fs::read_to_string(html)?;
    fs::write(dir.path().join("stage.html"), format!("{POLICY}{raw}"))?;
    for name in ["assets", "fonts"] {
        let source = folder.join(name);
        if !source.symlink_metadata().is_ok_and(|m| m.is_dir()) {
            continue;
        }
        let target = dir.path().join(name);
        fs::create_dir(&target)?;
        for entry in fs::read_dir(&source)? {
            let entry = entry?;
            if entry.file_type()?.is_file() {
                let dest = target.join(entry.file_name());
                if fs::hard_link(entry.path(), &dest).is_err() {
                    fs::copy(entry.path(), dest)?;
                }
            }
        }
    }
    Ok(dir)
}

fn call(page: &Page, method: &str, args: Value, end: Instant) -> Result<Value> {
    let (tx, rx) = mpsc::channel();
    let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |hr, json| {
        let _ = tx.send(hr.map(|_| json));
        Ok(())
    }));
    unsafe {
        page.view.CallDevToolsProtocolMethod(
            &HSTRING::from(method),
            &HSTRING::from(args.to_string()),
            &handler,
        )?;
    }
    let raw = wait(rx, end)?.with_context(|| format!("WebView2 画面采样失败（{method}）"))?;
    Ok(serde_json::from_str(&raw)?)
}

struct Stage<'a> {
    page: Page<'a>,
    width: u32,
    height: u32,
}

fn with_stage<T: Send>(
    html: &Path,
    folder: &Path,
    width: u32,
    height: u32,
    work: impl FnOnce(Stage) -> Result<T> + Send,
) -> Result<T> {
    ensure!(
        (1..=8192).contains(&width) && (1..=8192).contains(&height),
        "舞台尺寸超出范围"
    );
    let files = isolated_stage(html, folder)?;
    let mut config = Config::isolated(width as i32, height as i32);
    config.allow_script = true;
    config.paint = true;
    config.arguments=Some("--disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling".into());
    let end = Instant::now() + Duration::from_secs(45);
    on_sta(config, end, |page| {
        call(
            &page,
            "Emulation.setDeviceMetricsOverride",
            json!({"width":width,"height":height,"deviceScaleFactor":1,"mobile":false}),
            end,
        )?;
        // 内联画布的基线空隙也会触发系统滚动条，预检和录制统一隐藏。
        call(
            &page,
            "Emulation.setScrollbarsHidden",
            json!({"hidden": true}),
            end,
        )?;
        page.load_local(files.path(), "stage.html", end)?;
        let loaded = call(
            &page,
            "Runtime.evaluate",
            json!({
                "expression": "Promise.all([document.fonts.ready,...Array.from(document.images,i=>i.decode().catch(()=>{}))]).then(()=>true)",
                "awaitPromise":true,"returnByValue":true
            }),
            end,
        )?;
        ensure!(loaded["result"]["value"] == true, "未能载入舞台字体和素材");
        work(Stage {
            page,
            width,
            height,
        })
    })
}

impl Stage<'_> {
    fn capture(&self, end: Instant) -> Result<Vec<u8>> {
        let result = call(
            &self.page,
            "Page.captureScreenshot",
            json!({
                "format":"png","fromSurface":true,"captureBeyondViewport":false,"optimizeForSpeed":true
            }),
            end,
        )?;
        let data = result["data"].as_str().context("未收到舞台画面")?;
        let png = base64::engine::general_purpose::STANDARD.decode(data)?;
        ensure!(
            png.starts_with(b"\x89PNG\r\n\x1a\n")
                && png.get(16..20) == Some(&self.width.to_be_bytes()[..])
                && png.get(20..24) == Some(&self.height.to_be_bytes()[..]),
            "舞台截图尺寸异常，请更新 WebView2 后重试"
        );
        Ok(png)
    }

    // seek 先绘制同步的 DOM/Canvas，截图从同一浏览器实例的合成表面读取。
    fn frame(&self, index: i32, fps: u32, total: i32) -> Result<(Vec<u8>, bool)> {
        let end = Instant::now() + Duration::from_secs(20);
        let script = format!(
            r#"(() => {{
            window.__sipLastSeekError='';
            if(window.__sipStageMissingSeek||typeof window.__sipVideoSeek!=='function')return '缺少时间轴函数';
            let adjusted;
            try {{adjusted=window.__sipVideoSeek(Number(({index}/{fps}).toFixed(6)),{fps});}}
            catch(error){{window.__sipLastSeekError=String(error)}}
            if(window.__sipLastSeekError)return 'SIP_SEEK/{index}/'+String(window.__sipLastSeekError).slice(0,160);
            void document.body.offsetHeight;
            return adjusted===true?'adjusted':'';
        }})()"#
        );
        let result = self.page.eval(&script, end)?;
        let message = result.as_str().context("舞台脚本未返回绘制结果")?;
        if !matches!(message, "" | "adjusted") {
            return Err(capture_error(message.to_owned(), fps, total));
        }
        Ok((self.capture(end)?, message == "adjusted"))
    }

    fn sheet(&self, times: &[f64], indices: &[usize], path: &Path, end: Instant) -> Result<()> {
        if indices.is_empty() {
            return Ok(());
        }
        let cols = 3.min(indices.len() as u32);
        let w = self.width.min(360);
        let h = ((self.height * w) / self.width).max(1);
        let mut output = image::RgbImage::new(cols * w, (indices.len() as u32).div_ceil(cols) * h);
        for (pos, index) in indices.iter().copied().enumerate() {
            let t = times.get(index).context("选帧时刻缺失")?;
            self.page.eval(
                &format!("window.__sipVideoSeek({t}); void document.body.offsetHeight;"),
                end,
            )?;
            let shot = image::load_from_memory(&self.capture(end)?)?
                .thumbnail(w, h)
                .to_rgb8();
            image::imageops::replace(
                &mut output,
                &shot,
                i64::from(pos as u32 % cols * w),
                i64::from(pos as u32 / cols * h),
            );
        }
        output.save(path)?;
        Ok(())
    }
}

pub(in crate::video_gen) async fn audit_stage_html(
    html_path: PathBuf,
    base_dir: PathBuf,
    width: u32,
    height: u32,
    frames: &ReviewFrames,
    bottom_safe_px: u32,
    contact_sheet_path: Option<PathBuf>,
) -> Option<StageAudit> {
    let times = frames.times.clone();
    let indices = frames.indices.clone();
    if times.is_empty() {
        return None;
    }
    tokio::task::spawn_blocking(move || {
        with_stage(&html_path, &base_dir, width, height, |stage| {
            let end = Instant::now() + Duration::from_secs(90);
            let js = format!(
                "({})({})",
                include_str!("video_stage_audit.js"),
                json!({
                    "times":times,"width":width,"height":height,"safe":bottom_safe_px
                })
            );
            let raw = stage.page.eval(&js, end)?;
            let report = StageAudit::parse(raw.as_str().context("缺少预检数据")?, times.len())
                .context("预检数据不完整")?;
            if !report.fatal
                && let Some(path) = contact_sheet_path
            {
                stage.sheet(&times, &indices, &path, end)?;
            }
            Ok(report)
        })
    })
    .await
    .ok()?
    .ok()
}

pub(in crate::video_gen) async fn render_stage_to_mp4(
    ffmpeg_bin: PathBuf,
    html_path: PathBuf,
    base_dir: PathBuf,
    poster_path: PathBuf,
    audio_path: Option<PathBuf>,
    output_mp4: PathBuf,
    width: u32,
    height: u32,
    fps: u32,
    duration_sec: f64,
    poster_time_sec: f64,
    job_id: String,
    cancel: Arc<AtomicBool>,
) -> Result<usize> {
    let _guard = RENDER_LOCK.lock().await;
    let total = (duration_sec * f64::from(fps)).ceil() as i32;
    ensure!(total > 0 && duration_sec.is_finite(), "视频时长或帧率无效");
    let poster = ((poster_time_sec * f64::from(fps)).round() as i32).clamp(0, total - 1);
    tokio::task::spawn_blocking(move || {
        ensure!(!cancel.load(Ordering::Relaxed), "已取消视频生成");
        with_stage(&html_path, &base_dir, width, height, |stage| {
            let mut child = spawn_ffmpeg_encoder(
                &ffmpeg_bin,
                width,
                height,
                fps,
                total as usize,
                audio_path.as_deref(),
                &output_mp4,
                false,
            )?;
            // 持续排空错误管道，编码器报错时不能让写帧线程永久阻塞。
            let stderr = child.stderr.take();
            let reader = std::thread::spawn(move || {
                use std::io::Read;
                let mut errors = Vec::new();
                if let Some(mut err) = stderr {
                    let _ = err.read_to_end(&mut errors);
                }
                errors
            });
            let rendered = (|| -> Result<usize> {
                let mut input = child.stdin.take().context("无法连接视频编码器")?;
                let mut adjusted = 0;
                for i in 0..total {
                    ensure!(!cancel.load(Ordering::Relaxed), "已取消视频生成");
                    let (png, changed) = stage.frame(i, fps, total)?;
                    if i == poster {
                        image::load_from_memory(&png)?
                            .to_rgb8()
                            .save(&poster_path)?;
                    }
                    input.write_all(&png).context("FFmpeg 编码管道已关闭")?;
                    adjusted += usize::from(changed);
                    if i % 6 == 0 || i + 1 == total {
                        let ratio = f64::from(i + 1) / f64::from(total);
                        update_job(
                            &job_id,
                            "rendering",
                            &format!("正在按配音节奏合成画面… {:.0}%", ratio * 100.),
                            0.62 + ratio * 0.31,
                        );
                    }
                }
                Ok(adjusted)
            })();
            if rendered.is_err() {
                let _ = child.kill();
            }
            let status = child.wait().context("等待 FFmpeg 结束失败")?;
            let errors = reader.join().unwrap_or_default();
            let reason = String::from_utf8_lossy(&errors);
            if !status.success() && !reason.trim().is_empty() {
                return Err(anyhow!("FFmpeg 编码失败：{}", reason.trim()));
            }
            let adjusted = rendered?;
            ensure!(
                status.success() && fs::metadata(&output_mp4)?.len() >= 1024,
                "生成的 MP4 文件不完整"
            );
            Ok(adjusted)
        })
    })
    .await
    .map_err(|e| anyhow!("视频渲染线程中断：{e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::windows::process::CommandExt;

    #[test]
    #[ignore = "需要 WebView2，验证全高清输出和离线素材隔离"]
    fn windows_desktop_full_hd_stays_offline_and_fills_viewport() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let html = dir.path().join("stage.html");
        fs::create_dir(dir.path().join("assets"))?;
        image::RgbImage::from_pixel(2, 2, image::Rgb([16, 204, 96]))
            .save(dir.path().join("assets/test.png"))?;
        fs::write(dir.path().join("private.txt"), "private")?;
        fs::write(
            &html,
            r#"<!doctype html><html><body style="margin:0">
        <img src="./assets/test.png" style="width:100vw;height:100vh">
        <div style="position:absolute;top:1072px;left:1912px;width:8px;height:8px;background:rgb(240,32,16)"></div>
        <script>window.__sipVideoSeek=()=>false</script></body></html>"#,
        )?;
        with_stage(&html, dir.path(), 1920, 1080, |stage| {
            let end = Instant::now() + Duration::from_secs(15);
            let info = stage.page.eval(
                "[innerWidth,innerHeight,devicePixelRatio,document.images[0].naturalWidth]",
                end,
            )?;
            assert_eq!(info, json!([1920, 1080, 1, 2]));
            let blocked = call(
                &stage.page,
                "Runtime.evaluate",
                json!({
                    "expression":"fetch('./private.txt').then(()=>false,()=>true)",
                    "awaitPromise":true, "returnByValue":true
                }),
                end,
            )?;
            assert_eq!(blocked["result"]["value"], true);
            let (png, _) = stage.frame(0, 24, 1)?;
            let frame = image::load_from_memory(&png)?.to_rgb8();
            assert_eq!(frame.dimensions(), (1920, 1080));
            assert!(frame.get_pixel(0, 0)[1] > 180 && frame.get_pixel(1900, 1079)[1] > 180);
            assert!(frame.get_pixel(1919, 1079)[0] > 210);
            Ok(())
        })
    }

    #[tokio::test]
    #[ignore = "需要安装 WebView2，运行 FFmpeg 并复验编码后的音画"]
    async fn windows_desktop_renders_real_frames_poster_and_audio() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let dir = temp.path().join("细品 合成测试 #1");
        fs::create_dir(&dir)?;
        let html = dir.join("stage.html");
        let poster = dir.join("poster.jpg");
        let sheet = dir.join("review.jpg");
        let mp4 = dir.join("video.mp4");
        let audio = dir.join("audio.wav");
        fs::write(
            &html,
            r#"<!doctype html><html><head><style>body{margin:0; background:red;color:white;font:28px sans-serif}</style></head>
        <body><canvas width="320" height="180"></canvas><script>
        window.__sipVideoSeek=(t,fps)=>{
            const ctx=document.querySelector('canvas').getContext('2d');
            ctx.fillStyle=t<0.5?'#e92010':'#1030e9';ctx.fillRect(0,0,320,180);
            ctx.fillStyle='white';ctx.font='22px sans-serif';ctx.fillText(t<0.5?'第一幕 · Sip':'第二幕 · Windows',24,90);
            return t>0.8;
        };
        </script></body></html>"#,
        )?;
        let frames = ReviewFrames {
            times: vec![0.0, 0.75],
            indices: vec![0, 1],
        };
        let report = audit_stage_html(
            html.clone(),
            dir.clone(),
            320,
            180,
            &frames,
            0,
            Some(sheet.clone()),
        )
        .await
        .context("预检没有结果")?;
        ensure!(
            !report.fatal && sheet.is_file(),
            "分镜预检失败 {:?}",
            report.issues
        );
        let cancel = Arc::new(AtomicBool::new(false));
        let ffmpeg = videoclip::ensure_ffmpeg(temp.path(), &cancel, |_, _| {}).await?;
        let run = || {
            let mut c = Command::new(&ffmpeg);
            c.creation_flags(0x08000000)
                .args(["-hide_banner", "-loglevel", "error"]);
            c
        };
        ensure!(
            run()
                .args(["-f", "lavfi", "-i", "sine=frequency=440:duration=0.75"])
                .arg(&audio)
                .status()?
                .success(),
            "生成测试音频失败"
        );
        let changed = render_stage_to_mp4(
            ffmpeg.clone(),
            html.clone(),
            dir.clone(),
            poster.clone(),
            Some(audio),
            mp4.clone(),
            320,
            180,
            8,
            1.0,
            0.75,
            "synthetic".into(),
            cancel.clone(),
        )
        .await?;
        assert_eq!(changed, 1);
        let decoded = run()
            .arg("-i")
            .arg(&mp4)
            .args([
                "-map", "0:v:0", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
            ])
            .output()?;
        let size = 320 * 180 * 3;
        assert_eq!(decoded.stdout.len(), 8 * size);
        for (i, frame) in decoded.stdout.chunks_exact(size).enumerate() {
            // 画面中央有文字。四条边与四角必须绘满，避免录进滚动条或白边。
            for (idx, pixel) in frame.chunks_exact(3).enumerate() {
                let (x, y) = (idx % 320, idx / 320);
                if (3..317).contains(&x) && (3..177).contains(&y) {
                    continue;
                }
                let good = if i < 4 {
                    pixel[0] > 190 && pixel[2] < 60
                } else {
                    pixel[2] > 190 && pixel[0] < 60
                };
                assert!(good, "第 {i} 帧边缘 ({x},{y}) 颜色错误 {pixel:?}");
            }
        }
        let still = image::open(&poster)?.to_rgb8();
        assert_eq!(still.dimensions(), (320, 180));
        assert!(still.get_pixel(0, 0)[2] > 190);
        assert!(still.get_pixel(319, 179)[2] > 190);
        let sound = run()
            .arg("-i")
            .arg(&mp4)
            .args([
                "-map", "0:a:0", "-ac", "1", "-ar", "16000", "-f", "s16le", "pipe:1",
            ])
            .output()?;
        assert!((31_900..33_000).contains(&sound.stdout.len()));
        assert!(
            sound.stdout[..20_000]
                .chunks_exact(2)
                .any(|p| i16::from_le_bytes([p[0], p[1]]).unsigned_abs() > 500)
        );
        assert!(
            sound.stdout[28_000..]
                .chunks_exact(2)
                .all(|p| i16::from_le_bytes([p[0], p[1]]).unsigned_abs() < 100)
        );
        if let Some(path) = std::env::var_os("SIP_VIDEO_TEST_OUTPUT") {
            fs::copy(&mp4, path)?;
        }
        // 脚本异常须报告精确切点，以便上层只重绘出错的镜头。
        fs::write(
            &html,
            "<script>window.__sipVideoSeek=t=>{if(t>=0.25)throw Error('cut')}</script>",
        )?;
        let err = with_stage(&html, &dir, 320, 180, |stage| stage.frame(2, 8, 8)).unwrap_err();
        assert_eq!(err.downcast_ref::<SeekFailure>().unwrap().time, 0.25);
        cancel.store(true, Ordering::Relaxed);
        let err = render_stage_to_mp4(
            ffmpeg,
            html,
            dir,
            poster,
            None,
            mp4,
            320,
            180,
            8,
            1.,
            0.,
            "cancel".into(),
            cancel,
        )
        .await
        .unwrap_err();
        assert!(err.to_string().contains("取消"));
        Ok(())
    }
}
