//! [INPUT]: 文章原文与用户关注的主题。unicode-segmentation 提供句界。Markdown 与阅读器共用 markdown-rs 的 GFM 语法。
//! [OUTPUT]: 为主动推荐、限时选读和观点对照挑选一句可在正文中唯一定位的原文。
//! [POS]: 只读已入库的正文。不同格式在段落层合流。没有可靠原句时保留文章入口。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{
    recommend_terms::{cosine_sim, tokenize},
    rss_db::RssArticle,
};
use markdown::mdast::Node;
use unicode_segmentation::UnicodeSegmentation;

#[derive(Default)]
struct Paragraphs {
    // 只给前 120 段打分。在全文中核对是否重句，避免跳到另一处。
    text: String,
    ranges: Vec<std::ops::Range<usize>>,
}

impl Paragraphs {
    fn add(&mut self, raw: &str, eligible: bool) {
        let start = self.text.len();
        for part in raw.split_whitespace() {
            if self.text.len() > start {
                self.text.push(' ');
            }
            self.text.push_str(part);
        }
        let end = self.text.len();
        if eligible && end > start && self.ranges.len() < 120 {
            self.ranges.push(start..end);
        }
        self.text.push('\n');
    }

    fn collect_markdown(&mut self, body: &str) -> Option<()> {
        let mut options = markdown::ParseOptions::gfm();
        options.gfm_strikethrough_single_tilde = false;
        options.constructs.frontmatter = true;
        options.constructs.math_flow = true;
        options.constructs.math_text = true;
        let root = markdown::to_mdast(body, &options).ok()?;
        let mut stack = vec![&root];
        while let Some(node) = stack.pop() {
            match node {
                Node::Paragraph(_) => {
                    let mut text = String::new();
                    let mut prose = true;
                    let mut inline = vec![node];
                    while let Some(part) = inline.pop() {
                        match part {
                            Node::Text(s) => text.push_str(&s.value),
                            Node::Break(_) => text.push(' '),
                            Node::Paragraph(_)
                            | Node::Link(_)
                            | Node::LinkReference(_)
                            | Node::Emphasis(_)
                            | Node::Strong(_) => {
                                if let Some(children) = part.children() {
                                    inline.extend(children.iter().rev());
                                }
                            }
                            // 代码、公式、删除线和图像在文本视图里有不同的偏移。
                            _ => {
                                prose = false;
                                text.push_str(&part.to_string());
                            }
                        }
                    }
                    self.add(&text, prose);
                }
                Node::Root(_) | Node::Blockquote(_) | Node::List(_) | Node::ListItem(_) => {
                    if let Some(children) = node.children() {
                        stack.extend(children.iter().rev());
                    }
                }
                Node::Code(_) | Node::Heading(_) | Node::Table(_) => {
                    self.add(&node.to_string(), false)
                }
                _ => {}
            }
        }
        Some(())
    }

    fn collect_html(&mut self, html: &str) {
        let doc = dom_query::Document::from(html);
        for block in doc.select("p, h1, h2, h3, h4, h5, h6, pre").iter() {
            let prose = block.is("p")
                && block
                    .select("script, style, code, math, svg, img, del, br")
                    .is_empty();
            self.add(&block.text(), prose);
        }
    }

    fn choose(&self, title: &str, topics: &str) -> Option<String> {
        let title_terms = tokenize(title);
        let mut best = None;
        let mut best_score = -1.0;
        for range in &self.ranges {
            let paragraph = &self.text[range.clone()];
            let limit = paragraph
                .char_indices()
                .nth(1500)
                .map_or(paragraph.len(), |(n, _)| n);
            let text = &paragraph[..limit];
            let mut start = 0;
            for (offset, fragment) in text.split_sentence_bound_indices() {
                let end = offset + fragment.len();
                let quote = text[start..end].trim();
                // 英文称谓后的大写姓氏不另起一句。
                if matches!(
                    quote.split_whitespace().next_back(),
                    Some("Dr." | "Prof." | "Mr." | "Ms." | "Mrs." | "Sr." | "Jr.")
                ) {
                    continue;
                }
                start = end;
                let inner =
                    quote.trim_end_matches(['”', '’', '"', '\'', '」', '』', '）', ')', '»']);
                if !(18..=170).contains(&quote.chars().take(171).count())
                    || !inner.ends_with(['。', '！', '？', '.', '?', '!'])
                    || quote == title
                    || quote.contains("://")
                {
                    continue;
                }
                let matched = super::profile::matching_topic(topics, "", None, quote).is_some();
                let similarity = cosine_sim(&title_terms, &tokenize(quote));
                let score = similarity + if matched { 1.0 } else { 0.0 };
                if score <= best_score || self.text.match_indices(quote).take(2).count() != 1 {
                    continue;
                }
                best = Some(quote.to_string());
                best_score = score;
            }
        }
        best
    }
}

pub(super) fn starting_quote(article: &RssArticle, topics: &str) -> Option<String> {
    let body = article.content_html.as_deref()?;
    if body.is_empty() || body.len() > 800_000 {
        return None;
    }
    let mut paragraphs = Paragraphs::default();
    if article.origin == "obsidian" {
        paragraphs.collect_markdown(body)?;
    } else {
        paragraphs.collect_html(body);
    }
    paragraphs.choose(&article.title, topics)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn select(body: &str, markdown: bool, topic: &str) -> Option<String> {
        let article = RssArticle {
            origin: if markdown { "obsidian" } else { "personal" }.to_string(),
            content_html: Some(body.to_string()),
            title: "湿地笔记".to_string(),
            ..Default::default()
        };
        starting_quote(&article, topic)
    }

    #[test]
    fn markdown_skips_non_prose_and_returns_displayed_link_text() {
        let expected = "河流生态的变化，能从沿岸水鸟的种类与数量中看出来。";
        let body = "# 河流生态需要观察和讨论，标题不能当作正文选句。\n\n```js\n河流生态写在代码片段里，不应该用这句话给读者出题。\n```\n\n第一组在上游观察了八周。他们把调查方法写成了图解。\n\n> **河流生态**的变化，能从[沿岸水鸟](https://example.org/birds)的种类与数量中看出来。";
        assert_eq!(select(body, true, "- 河流生态").as_deref(), Some(expected));
        let repeated = format!("{body}\n\n{expected}");
        assert_ne!(
            select(&repeated, true, "- 河流生态").as_deref(),
            Some(expected)
        );
        assert!(
            select(
                "```\n只写在代码段中的话不能被选为新的试读原文。\n```",
                true,
                ""
            )
            .is_none()
        );
    }

    #[test]
    fn html_and_markdown_keep_inline_emphasis_in_context() {
        let sentence = "Retrieval practice beats repeated reading.";
        let html = "<p>We recorded three groups in May. <em>Retrieval practice</em> beats repeated reading.</p>";
        let md = "We recorded three groups in May. **Retrieval practice** beats repeated reading.";
        for (body, markdown) in [(html, false), (md, true)] {
            assert_eq!(
                select(body, markdown, "- retrieval practice").as_deref(),
                Some(sentence)
            );
        }
        let inline = "<p>记录<em>河流生态</em>的变化，能帮我们核对沿岸水鸟的数量与种类。</p>";
        assert_eq!(
            select(inline, false, "- 河流生态").as_deref(),
            Some("记录河流生态的变化，能帮我们核对沿岸水鸟的数量与种类。")
        );
        assert_eq!(select("<p>图 2</p>", false, ""), None);
    }

    #[test]
    fn quote_keeps_closing_marks_and_does_not_break_at_titles_or_decimals() {
        for sentence in [
            "The discussion with Dr. Cole lasted for three weeks.",
            "We compared the U.S. data with observations abroad.",
            "The share of returning readers reached 32.7% last year.",
            "他说：“这次测量记录了过去三十年里最高的水位。”",
            "「A precise observation makes a better reading note.」",
        ] {
            assert_eq!(select(sentence, true, "").as_deref(), Some(sentence));
            let html = format!("<p>{sentence}</p>");
            assert_eq!(select(&html, false, "").as_deref(), Some(sentence));
        }
    }

    #[test]
    fn repeated_passages_after_the_scoring_limit_are_not_jump_targets() {
        let repeat = "沿着小径走到底，能看见浅滩上还有许多水鸟。";
        let text = format!("{repeat}\n\n{}{repeat}", "一段。\n\n".repeat(125));
        assert_eq!(select(&text, true, ""), None);
        assert_eq!(
            select(&format!("<p>{repeat}</p><p>{repeat}</p>"), false, ""),
            None
        );
    }

    #[test]
    fn html_prefers_a_unique_sentence_about_the_readers_interest() {
        let target = "河流生态的变化，能从沿岸水鸟的种类与数量中看出来。";
        let repeat = "沿着小径走到底，能看见浅滩上还有许多水鸟。";
        let html = format!(
            "<p>{repeat}</p><p>{repeat}</p><p>清晨的雾气散开后，对岸的芦苇露出了轮廓。{target}</p>"
        );
        assert_eq!(select(&html, false, "- 河流生态").as_deref(), Some(target));
    }
}
