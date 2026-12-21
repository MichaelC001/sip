/**
 * [INPUT]: depends on chrono, rss_db::{RssArticle, HighlightItem}
 * [OUTPUT]: 仅按阅读时长筛选时估算分钟数。旧暂存文章按已读状态匹配。exports ParsedQuery Omnivore-style composable Query DSL parser and matchers for articles and highlights
 * [POS]: Unified query grammar powering global search, local folder filters, and conditional Obsidian export filters in ext/sip-native
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::rss_db::{HighlightItem, RssArticle};
use chrono::Utc;

#[derive(Clone, Debug, PartialEq)]
pub enum TimeOp {
    Lt(i32),
    Lte(i32),
    Gt(i32),
    Gte(i32),
}

#[derive(Clone, Debug, Default)]
pub struct ParsedQuery {
    pub states: Vec<String>,
    pub exclude_states: Vec<String>,
    pub types: Vec<String>,
    pub exclude_types: Vec<String>,
    pub labels: Vec<String>,
    pub exclude_labels: Vec<String>,
    pub sources: Vec<String>,
    pub has_highlights: Option<bool>,
    pub has_notes: Option<bool>,
    pub has_images: Option<bool>,
    pub time_filters: Vec<TimeOp>,
    pub saved_since_ts: Option<i64>,
    pub free_terms: Vec<String>,
}

impl ParsedQuery {
    pub fn parse(input: &str) -> Self {
        let mut q = ParsedQuery::default();
        for raw_tok in tokenize_query(input) {
            let tok = raw_tok.trim();
            if tok.is_empty() {
                continue;
            }
            let (neg, body) = if let Some(rest) = tok.strip_prefix('-') {
                (true, rest)
            } else {
                (false, tok)
            };

            if let Some((k_raw, v_raw)) = body.split_once(':') {
                let key = k_raw.trim().to_ascii_lowercase();
                let val = unquote(v_raw.trim());
                if val.is_empty() {
                    continue;
                }
                let val_low = val.to_ascii_lowercase();
                match key.as_str() {
                    "state" | "in" | "is" => {
                        if neg {
                            q.exclude_states.push(val_low);
                        } else {
                            q.states.push(val_low);
                        }
                    }
                    "type" | "origin" | "kind" => {
                        let normalized = match val_low.as_str() {
                            "clip" | "clipper" | "vault" | "md" => "obsidian".to_string(),
                            "feed" => "personal".to_string(),
                            other => other.to_string(),
                        };
                        if neg {
                            q.exclude_types.push(normalized);
                        } else {
                            q.types.push(normalized);
                        }
                    }
                    "label" | "tag" => {
                        if neg {
                            q.exclude_labels.push(val_low);
                        } else {
                            q.labels.push(val_low);
                        }
                    }
                    "source" | "from" | "folder" => {
                        q.sources.push(val_low);
                    }
                    "has" => match val_low.as_str() {
                        "highlights" | "highlight" | "hl" => q.has_highlights = Some(!neg),
                        "notes" | "note" => q.has_notes = Some(!neg),
                        "images" | "image" | "cover" => q.has_images = Some(!neg),
                        _ => q.free_terms.push(tok.to_ascii_lowercase()),
                    },
                    "time" | "read" | "minutes" => {
                        if let Some(op) = parse_time_op(&val_low) {
                            q.time_filters.push(op);
                        }
                    }
                    "saved" | "since" | "after" => {
                        if let Some(ts) = parse_saved_since(&val_low) {
                            q.saved_since_ts = Some(ts);
                        }
                    }
                    _ => {
                        q.free_terms.push(tok.to_ascii_lowercase());
                    }
                }
            } else {
                q.free_terms.push(unquote(tok).to_ascii_lowercase());
            }
        }
        q
    }

    pub fn is_empty(&self) -> bool {
        self.states.is_empty()
            && self.exclude_states.is_empty()
            && self.types.is_empty()
            && self.exclude_types.is_empty()
            && self.labels.is_empty()
            && self.exclude_labels.is_empty()
            && self.sources.is_empty()
            && self.has_highlights.is_none()
            && self.has_notes.is_none()
            && self.has_images.is_none()
            && self.time_filters.is_empty()
            && self.saved_since_ts.is_none()
            && self.free_terms.is_empty()
    }

    pub fn has_structured_filters(&self) -> bool {
        !self.states.is_empty()
            || !self.exclude_states.is_empty()
            || !self.types.is_empty()
            || !self.exclude_types.is_empty()
            || !self.labels.is_empty()
            || !self.exclude_labels.is_empty()
            || !self.sources.is_empty()
            || self.has_highlights.is_some()
            || self.has_notes.is_some()
            || self.has_images.is_some()
            || !self.time_filters.is_empty()
            || self.saved_since_ts.is_some()
    }

    pub fn matches_article(&self, art: &RssArticle) -> bool {
        let effective_state = if !art.triage_status.is_empty() && art.triage_status!="later" {
            art.triage_status.as_str()
        } else if art.is_read {
            "archive"
        } else {
            "inbox"
        };

        if !self.states.is_empty() {
            let matched = self.states.iter().any(|st| match st.as_str() {
                "inbox" => effective_state == "inbox" && !art.is_read,
                "shortlist" | "starred" | "bookmarked" => {
                    effective_state == "shortlist" || art.is_bookmarked
                }
                "archive" | "archived" | "read" => effective_state == "archive" || art.is_read,
                "unread" => !art.is_read,
                other => effective_state == other,
            });
            if !matched {
                return false;
            }
        }
        for ex in &self.exclude_states {
            let hit = match ex.as_str() {
                "inbox" => effective_state == "inbox" && !art.is_read,
                "shortlist" | "bookmarked" => effective_state == "shortlist" || art.is_bookmarked,
                "archive" | "archived" | "read" => effective_state == "archive" || art.is_read,
                "unread" => !art.is_read,
                other => effective_state == other,
            };
            if hit {
                return false;
            }
        }

        if !self.types.is_empty() {
            let origin = art.origin.to_ascii_lowercase();
            let matched = self.types.iter().any(|t| match t.as_str() {
                "all" => true,
                "rss" => origin == "qiaomu" || origin == "personal",
                other => origin == other,
            });
            if !matched {
                return false;
            }
        }
        for ex in &self.exclude_types {
            let origin = art.origin.to_ascii_lowercase();
            let hit = match ex.as_str() {
                "rss" => origin == "qiaomu" || origin == "personal",
                other => origin == other,
            };
            if hit {
                return false;
            }
        }

        let art_labels: Vec<String> = art.labels.iter().map(|s| s.to_ascii_lowercase()).collect();
        for req in &self.labels {
            if !art_labels.iter().any(|l| l == req || l.contains(req)) {
                return false;
            }
        }
        for ex in &self.exclude_labels {
            if art_labels.iter().any(|l| l == ex || l.contains(ex)) {
                return false;
            }
        }

        if !self.sources.is_empty() {
            let src_name = art.source_name.to_ascii_lowercase();
            let src_id = art.source_id.to_ascii_lowercase();
            if !self
                .sources
                .iter()
                .any(|s| src_name.contains(s) || src_id.contains(s))
            {
                return false;
            }
        }

        if let Some(want_hl) = self.has_highlights {
            let has_hl = art.highlight_count > 0;
            if has_hl != want_hl {
                return false;
            }
        }
        if let Some(want_note) = self.has_notes {
            let has_note = art
                .doc_note
                .as_deref()
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false);
            if has_note != want_note {
                return false;
            }
        }
        if let Some(want_img) = self.has_images {
            let has_img = art
                .image
                .as_deref()
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false);
            if has_img != want_img {
                return false;
            }
        }

        if !self.time_filters.is_empty() {
            let mins = if art.reading_minutes > 0 {
                art.reading_minutes
            } else {
                estimate_reading_minutes(art.content_html.as_deref().unwrap_or(&art.summary))
            };
            for op in &self.time_filters {
                let ok = match *op {
                    TimeOp::Lt(v) => mins < v,
                    TimeOp::Lte(v) => mins <= v,
                    TimeOp::Gt(v) => mins > v,
                    TimeOp::Gte(v) => mins >= v,
                };
                if !ok {
                    return false;
                }
            }
        }

        if let Some(since_ts) = self.saved_since_ts {
            if art.published_ts < since_ts {
                return false;
            }
        }

        if !self.free_terms.is_empty() {
            let hay = format!(
                "{} {} {} {} {} {}",
                art.title,
                art.title_zh.as_deref().unwrap_or(""),
                art.summary,
                art.source_name,
                art.doc_note.as_deref().unwrap_or(""),
                art.labels.join(" ")
            )
            .to_ascii_lowercase();
            for term in &self.free_terms {
                if !hay.contains(term) {
                    return false;
                }
            }
        }

        true
    }

    pub fn matches_highlight(&self, h: &HighlightItem) -> bool {
        if !self.types.is_empty() {
            let k = h.source_kind.to_ascii_lowercase();
            let matched = self.types.iter().any(|t| match t.as_str() {
                "all" => true,
                "rss" | "article" => k == "article",
                "obsidian" | "clip" => k == "obsidian" || k == "web_clip",
                other => k == other,
            });
            if !matched {
                return false;
            }
        }
        if let Some(want_note) = self.has_notes {
            let has_note = !h.note.trim().is_empty();
            if has_note != want_note {
                return false;
            }
        }
        let h_tags: Vec<String> = h.tags.iter().map(|t| t.to_ascii_lowercase()).collect();
        for req in &self.labels {
            if !h_tags.iter().any(|t| t == req || t.contains(req)) {
                return false;
            }
        }
        for ex in &self.exclude_labels {
            if h_tags.iter().any(|t| t == ex || t.contains(ex)) {
                return false;
            }
        }
        if let Some(since_ts) = self.saved_since_ts {
            let created_sec = if h.created_at > 10_000_000_000 {
                h.created_at / 1000
            } else {
                h.created_at
            };
            if created_sec < since_ts {
                return false;
            }
        }
        if !self.free_terms.is_empty() {
            let hay = format!(
                "{} {} {} {} {} {}",
                h.quote_orig,
                h.quote_zh,
                h.note,
                h.source_title,
                h.source_author,
                h.tags.join(" ")
            )
            .to_ascii_lowercase();
            for term in &self.free_terms {
                if !hay.contains(term) {
                    return false;
                }
            }
        }
        true
    }
}

pub fn estimate_reading_minutes(text: &str) -> i32 {
    if text.trim().is_empty() {
        return 1;
    }
    let mut cjk = 0usize;
    let mut latin_words = 0usize;
    let mut in_word = false;
    let mut in_tag = false;
    for ch in text.chars() {
        if ch == '<' {
            in_tag = true;
            in_word = false;
            continue;
        }
        if ch == '>' {
            in_tag = false;
            continue;
        }
        if in_tag {
            continue;
        }
        if is_cjk(ch) {
            cjk += 1;
            in_word = false;
        } else if ch.is_ascii_alphanumeric() {
            if !in_word {
                latin_words += 1;
                in_word = true;
            }
        } else {
            in_word = false;
        }
    }
    let minutes = (cjk as f64 / 360.0) + (latin_words as f64 / 220.0);
    minutes.ceil().max(1.0) as i32
}

fn is_cjk(c: char) -> bool {
    matches!(
        c as u32,
        0x4E00..=0x9FFF | 0x3400..=0x4DBF | 0x3040..=0x30FF | 0xAC00..=0xD7AF
    )
}

fn tokenize_query(input: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut cur = String::new();
    let mut in_quote = false;
    for ch in input.chars() {
        match ch {
            '"' => {
                in_quote = !in_quote;
                cur.push(ch);
            }
            c if c.is_whitespace() && !in_quote => {
                if !cur.is_empty() {
                    tokens.push(std::mem::take(&mut cur));
                }
            }
            _ => cur.push(ch),
        }
    }
    if !cur.is_empty() {
        tokens.push(cur);
    }
    tokens
}

fn unquote(s: &str) -> String {
    let trimmed = s.trim();
    if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        trimmed[1..trimmed.len() - 1].to_string()
    } else {
        trimmed.to_string()
    }
}

fn parse_time_op(raw: &str) -> Option<TimeOp> {
    let s = raw.trim().trim_end_matches("min").trim_end_matches('m');
    if let Some(rest) = s.strip_prefix("<=") {
        return rest.trim().parse::<i32>().ok().map(TimeOp::Lte);
    }
    if let Some(rest) = s.strip_prefix(">=") {
        return rest.trim().parse::<i32>().ok().map(TimeOp::Gte);
    }
    if let Some(rest) = s.strip_prefix('<') {
        return rest.trim().parse::<i32>().ok().map(TimeOp::Lt);
    }
    if let Some(rest) = s.strip_prefix('>') {
        return rest.trim().parse::<i32>().ok().map(TimeOp::Gt);
    }
    s.trim().parse::<i32>().ok().map(TimeOp::Lte)
}

fn parse_saved_since(raw: &str) -> Option<i64> {
    let now = Utc::now().timestamp();
    let clean = raw.trim().trim_end_matches("..");
    if clean == "today" {
        return Some(now - 86_400);
    }
    if let Some(days) = clean.strip_suffix('d').and_then(|n| n.parse::<i64>().ok()) {
        return Some(now - days.max(0) * 86_400);
    }
    if let Some(weeks) = clean.strip_suffix('w').and_then(|n| n.parse::<i64>().ok()) {
        return Some(now - weeks.max(0) * 7 * 86_400);
    }
    if let Some(hours) = clean.strip_suffix('h').and_then(|n| n.parse::<i64>().ok()) {
        return Some(now - hours.max(0) * 3_600);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_article() -> RssArticle {
        RssArticle {
            id: "obs:1".into(),
            source_id: "obs:src1".into(),
            source_name: "Clippings".into(),
            origin: "obsidian".into(),
            title: "Agent Memory Architecture".into(),
            title_zh: None,
            summary: "Notes on episodic memory".into(),
            link: "https://example.com/agent".into(),
            image: Some("http://127.0.0.1/img.png".into()),
            audio_url: None,
            video_url: None,
            published: None,
            published_ts: Utc::now().timestamp() - 3600,
            content_html: Some("short content".into()),
            rewrite_title: None,
            rewrite_body: None,
            translation_md: None,
            is_read: false,
            is_bookmarked: false,
            has_rewrite: false,
            has_translation: false,
            local_path: Some("/vault/Clippings/agent.md".into()),
            labels: vec!["AI".into(), "Agent".into()],
            doc_note: Some("Great breakdown".into()),
            triage_status: "inbox".into(),
            reading_minutes: 4,
            highlight_count: 2,
            social_meta_json: None,
        }
    }

    #[test]
    fn parses_and_matches_omnivore_dsl() {
        let art = sample_article();
        let q = ParsedQuery::parse(
            r#"state:inbox type:obsidian has:highlights has:notes label:AI -label:archive time:<6m saved:7d.. memory"#,
        );
        assert!(q.matches_article(&art));

        let q_fail_time = ParsedQuery::parse("time:>10m");
        assert!(!q_fail_time.matches_article(&art));

        let q_fail_excl = ParsedQuery::parse("-label:agent");
        assert!(!q_fail_excl.matches_article(&art));
    }

    #[test]
    fn estimates_cjk_and_latin_reading_time() {
        let cjk = "字".repeat(720);
        assert_eq!(estimate_reading_minutes(&cjk), 2);
        assert_eq!(estimate_reading_minutes("hello world"), 1);
    }
}
