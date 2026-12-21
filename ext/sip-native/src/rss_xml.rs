/**
 * [INPUT]: rss_api 在 roxmltree 首次解析失败后传入有长度上限的订阅。
 * [OUTPUT]: clean_feed_noise 仅修复已识别的格式问题。无法安全修复时返回 None。
 * [POS]: RSS 与 Atom 共用重试入口。保留 CDATA、注释和合法引用。禁止展开自定义实体。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use std::fmt::Write;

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
