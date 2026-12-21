/**
 * [INPUT]: rss_api 传入响应块与解析失败的订阅。roxmltree 验证完整条目。
 * [OUTPUT]: FeedBuffer 只读到可验证的首批条目。clean_feed_noise 仅修复已识别的格式问题。
 * [POS]: RSS 与 Atom 共用重试入口。保留 CDATA、注释和合法引用。禁止展开自定义实体。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use std::fmt::Write;

pub(crate) const ITEM_LIMIT: usize = 50;
const BYTE_LIMIT: usize = 10 * 1024 * 1024;

pub(crate) struct FeedBuffer {
    bytes: Vec<u8>,
    probe_at: usize,
}

impl FeedBuffer {
    pub(crate) fn new() -> Self {
        Self {
            bytes: Vec::new(),
            probe_at: 128 * 1024,
        }
    }

    pub(crate) fn append(&mut self, chunk: &[u8]) -> anyhow::Result<Option<String>> {
        let available = BYTE_LIMIT - self.bytes.len();
        self.bytes
            .extend_from_slice(&chunk[..chunk.len().min(available)]);
        // 按倍增阈值检查，避免每次网络回调都重新扫描长文。
        if self.bytes.len() >= self.probe_at {
            self.probe_at = (self.bytes.len() * 2).min(BYTE_LIMIT);
            if let Some(xml) = first_page(&self.bytes) {
                return Ok(Some(xml));
            }
        }
        anyhow::ensure!(chunk.len() <= available, "订阅源内容超过 10 MB 限制");
        Ok(None)
    }

    pub(crate) fn finish(self) -> String {
        String::from_utf8(self.bytes)
            .unwrap_or_else(|error| String::from_utf8_lossy(error.as_bytes()).into_owned())
    }
}

// 很长的播客订阅也走文章导入。只有与入库上限相同的完整条目才能替代整份响应。
// 结束标签只是候选。若它位于 CDATA 或注释里，XML 或直系子项数校验会失败。
fn first_page(bytes: &[u8]) -> Option<String> {
    let raw = match std::str::from_utf8(bytes) {
        Ok(s) => s,
        Err(e) if e.error_len().is_none() => std::str::from_utf8(&bytes[..e.valid_up_to()]).ok()?,
        Err(_) => return None,
    };
    let xml = raw.trim_start_matches('\u{feff}').trim_start();
    for (item, end, close) in [
        ("item", "</item>", "</channel></rss>"),
        ("entry", "</entry>", "</feed>"),
    ] {
        let Some((start, _)) = xml.match_indices(end).nth(ITEM_LIMIT - 1) else {
            continue;
        };
        let mut prefix = xml[..start + end.len()].to_owned();
        prefix.push_str(close);
        let Ok(doc) = roxmltree::Document::parse(&prefix) else {
            continue;
        };
        let root = doc.root_element();
        let parent = match (root.tag_name().name(), item) {
            ("rss", "item") => root.children().find(|n| n.tag_name().name() == "channel")?,
            ("feed", "entry") => root,
            _ => continue,
        };
        if parent
            .children()
            .filter(|n| n.tag_name().name() == item)
            .count()
            == ITEM_LIMIT
        {
            return Some(prefix);
        }
    }
    None
}

fn trim_trailing_script(xml: &str) -> &str {
    for tag in ["</rss>", "</feed>", "</rdf:RDF>"] {
        if let Some((before, tail)) = xml.rsplit_once(tag) {
            let suffix = tail.trim_start();
            if suffix.starts_with("<script>")
                || suffix.starts_with("<script ")
                || (suffix.starts_with(r#"<span id="enkoder_"#)
                    && suffix.contains("</span><script"))
            {
                return &xml[..before.len() + tag.len()];
            }
        }
    }
    xml
}

// 仅查找短实体名。URL 中 &page=2 和标题中的 A & B 都按字面量保留。
fn append_reference(input: &str, output: &mut String) -> Option<usize> {
    let name_len = input.as_bytes()[1..]
        .iter()
        .take(33)
        .take_while(|b| b.is_ascii_alphanumeric() || **b == b'#')
        .count();
    if name_len == 0 || input.as_bytes().get(1 + name_len) != Some(&b';') {
        output.push_str("&amp;");
        return Some(1);
    }
    let entity = &input[..name_len + 2];
    if matches!(entity, "&amp;" | "&lt;" | "&gt;" | "&quot;" | "&apos;") || entity.starts_with("&#")
    {
        output.push_str(entity);
    } else {
        let decoded = html_escape::decode_html_entities(entity);
        if decoded == entity {
            return None;
        }
        // 数字引用能保留引号和尖括号的文本语义，不能改变属性或标签边界。
        for c in decoded.chars() {
            write!(output, "&#{};", c as u32).ok()?;
        }
    }
    Some(entity.len())
}

pub(crate) fn clean_feed_noise(xml: &str) -> Option<String> {
    let body = trim_trailing_script(xml);
    let invalid = |c: char| c < ' ' && !matches!(c, '\n' | '\r' | '\t');
    let cleaned;
    let mut rest = if body.contains(invalid) {
        cleaned = body.replace(invalid, "");
        cleaned.as_str()
    } else {
        body
    };
    let mut out = String::with_capacity(rest.len());
    let mut prolog = true;
    // 限制异常输入的扩张。每轮至少消耗一个字节，不反复解析整棵文档。
    let max_size = rest.len().saturating_add(2 * 1024 * 1024);
    while let Some(start) = rest.find(['<', '&']) {
        out.push_str(&rest[..start]);
        rest = &rest[start..];
        if rest.starts_with('&') {
            let consumed = append_reference(rest, &mut out)?;
            rest = &rest[consumed..];
            if out.len() + rest.len() > max_size {
                return None;
            }
            continue;
        }
        let len = if rest.starts_with("<![CDATA[") {
            rest.find("]]>")? + 3
        } else if rest.starts_with("<!--") {
            rest.find("-->")? + 3
        } else if rest.starts_with("<?") {
            rest.find("?>")? + 2
        } else if rest.starts_with("<!DOCTYPE") {
            let (decl, tail) = rest.split_once('>')?;
            if !prolog || decl.contains('[') {
                return None;
            }
            prolog = false;
            rest = tail;
            continue;
        } else {
            prolog = false;
            1
        };
        out.push_str(&rest[..len]);
        rest = &rest[len..];
    }
    out.push_str(rest);
    (out != xml).then_some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rss_api::parse_feed_xml;

    #[test]
    fn only_returns_a_complete_page_in_source_order() {
        for (start, item, end) in [
            (
                "<rss><channel><title>例</title>",
                "item",
                "</channel></rss>",
            ),
            (
                "<feed xmlns='http://www.w3.org/2005/Atom'><title>例</title>",
                "entry",
                "</feed>",
            ),
        ] {
            let row = |i: usize| format!("<{item}><title>文章{i}</title><id>{i}</id></{item}>");
            let rows = (0..ITEM_LIMIT).map(row).collect::<String>();
            let mut response = format!("{start}{rows}<{item}><title>半").into_bytes();
            response.pop();
            let page = first_page(&response).unwrap();
            assert_eq!(page, format!("{start}{rows}{end}"));
            assert!(
                first_page(format!("{start}{}{end}", rows.replacen(&row(0), "", 1)).as_bytes())
                    .is_none()
            );
            let fake = format!("{start}<![CDATA[</{item}>]]>{rows}{end}");
            assert!(first_page(fake.as_bytes()).is_none());
            let hidden = format!("{start}<!-- </{item}> -->{rows}{end}");
            assert!(first_page(hidden.as_bytes()).is_none());
        }
    }

    #[test]
    fn reads_long_stream_without_buffering_archives() {
        let mut feed = FeedBuffer::new();
        assert!(
            feed.append(b"<rss><channel><title>Sip</title>")
                .unwrap()
                .is_none()
        );
        let row = format!("<item><title>{}</title></item>", "x".repeat(4000));
        let mut stopped = None;
        for i in 1..=3000 {
            if let Some(body) = feed.append(row.as_bytes()).unwrap() {
                stopped = Some(i);
                assert_eq!(body.matches("</item>").count(), ITEM_LIMIT);
                break;
            }
        }
        assert!(matches!(stopped, Some(ITEM_LIMIT..=80)));
        assert!(feed.bytes.len() < 320 * 1024);
    }

    #[test]
    fn feed_counts_actual_bytes_and_refuses_to_store_an_oversize_chunk() {
        let mut feed = FeedBuffer::new();
        feed.bytes.resize(BYTE_LIMIT - 2, b'x');
        assert!(feed.append(b"ok").unwrap().is_none());
        assert!(feed.append(b"!").is_err());
        assert_eq!(feed.bytes.len(), BYTE_LIMIT);
        assert!(feed.bytes.ends_with(b"ok"));
    }

    #[test]
    fn recovers_unescaped_ampersands_in_titles_and_links() {
        let xml = r#"<rss><channel><title>A & B</title><item><title>&lsquo;Sip&rsquo; & C</title>
        <link>https://example.org/x?a=1&b=2&amp;c=3</link>
        <description><![CDATA[<p>A & B &lsquo;</p>]]></description></item></channel></rss>"#;
        let (name, _, articles) =
            parse_feed_xml("f", "https://example.org", "fallback", xml).unwrap();
        assert_eq!(name, "A & B");
        assert_eq!(articles[0].title, "‘Sip’ & C");
        assert_eq!(articles[0].link, "https://example.org/x?a=1&b=2&c=3");
        let after = clean_feed_noise(xml).unwrap();
        assert!(after.contains("<![CDATA[<p>A & B &lsquo;</p>]]>"));
        assert!(clean_feed_noise(&after).is_none());
    }

    #[test]
    fn atom_keeps_quoted_attributes_comments_and_character_data() {
        let xml = r#"<feed><!-- A & B --><entry><link href="https://example.org/?a=1&b=2"/>
        <title>A & B &#x2b; &#43; &amp; &quot; &lt; &apos; &gt; &nbsp;</title>
        <summary><![CDATA[<!DOCTYPE html>&notAnEntity;]]></summary></entry></feed>"#;
        let out = clean_feed_noise(xml).unwrap();
        let doc = roxmltree::Document::parse(&out).unwrap();
        let link = doc.descendants().find(|n| n.has_tag_name("link")).unwrap();
        assert_eq!(link.attribute("href"), Some("https://example.org/?a=1&b=2"));
        assert!(out.contains("<!-- A & B -->"));
        assert!(out.contains("<![CDATA[<!DOCTYPE html>&notAnEntity;]]>"));
        assert!(out.contains("&#x2b; &#43; &amp; &quot; &lt; &apos; &gt; &#160;"));
    }

    #[test]
    fn does_not_resolve_unknown_entities_or_repair_cut_articles() {
        for input in [
            "<!DOCTYPE rss [<!ENTITY a 'hello'>]><rss>&a;</rss>",
            "<rss>&unknown;</rss>",
            "<rss><!DOCTYPE invalid><item>A & B</item></rss>",
            "<rss><item><![CDATA[abc & xyz</item></rss>",
            "<rss><item>A & B</rss>",
            "<rss/> <rss/>",
        ] {
            assert!(parse_feed_xml("f", "https://example.org", "", input).is_err());
        }
        let suffix = r#"<span id="enkoder_0">email hidden</span><script>noop()</script>"#;
        assert_eq!(clean_feed_noise(&format!("<rss/>{suffix}")), None);
        assert_eq!(
            clean_feed_noise(&format!("<rss></rss>{suffix}")).as_deref(),
            Some("<rss></rss>")
        );
    }
}
