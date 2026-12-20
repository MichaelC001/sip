/**
 * [INPUT]: video_custom 提供首帧前就已失败的作者 HTML。
 * [OUTPUT]: repair 为前导零、衰减公式的负号和同名绘图函数生成候选稿。
 * [POS]: 只识别单个严格模式脚本。此处不执行脚本。StagePreview 用原分镜逐镜裁定。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use once_cell::sync::Lazy;
use regex::{Match, Regex};
use std::ops::Range;

// 只取独立内联脚本或其最外层立即调用函数。拒绝模块、外链和跨脚本作用域。
fn script(raw: &str) -> Option<Range<usize>> {
    static HEADER: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r#"^\s*(\(\s*(?:function\s*\(\s*\)|\(\s*\)\s*=>)\s*\{\s*)?(?:"use strict"|'use strict')\s*;"#).unwrap()
    });
    static END: Lazy<Regex> = Lazy::new(|| Regex::new(r"\}\s*\)\s*\(\s*\)\s*;?\s*$").unwrap());
    if raw.len() > 256 * 1024 {
        return None;
    }
    let html = raw.to_ascii_lowercase();
    if html.matches("<script").count() != 1 || html.matches("</script").count() != 1 {
        return None;
    }
    let start = html.find("<script>")? + "<script>".len();
    let end = html.find("</script>")?;
    let code = raw.get(start..end)?;
    let header = HEADER.captures(code)?;
    let until = if header.get(1).is_some() {
        start + END.find(code)?.start()
    } else {
        end
    };
    Some(start + header.get(0)?.end()..until)
}

// 保留原字节范围。跳过注释。字符串和简单模板整体只读。
// 正则字面量、嵌套模板和转义标识符交给原修订流程，避免误改台词。
fn tokens(body: &str) -> Option<Vec<Match<'_>>> {
    static TOKEN: Lazy<Regex> = Lazy::new(|| {
        Regex::new(
            r#"(?x)
            //[^\r\n\u{2028}\u{2029}]* | /\*(?s:.*?)\*/
          | "(?:\\.|[^"\\\r\n])*" | '(?:\\.|[^'\\\r\n])*'
          | \x60(?:\\.|[^\x60\\$]|\$\{[^{}\x60\\]*\})*\x60
          | (?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?
          | [\w$]+ | => | \S
        "#,
        )
        .unwrap()
    });
    let mut out = Vec::new();
    let mut controls = Vec::new();
    let mut prev = "";
    let mut after_control = false;
    for token in TOKEN.find_iter(body) {
        let s = token.as_str();
        if s.starts_with("//") || s.starts_with("/*") {
            continue;
        }
        if matches!(s, "'" | "\"" | "\x60" | "\\" | "#" | "eval" | "Function") {
            return None;
        }
        if s == "/" {
            // 只接受明确跟在操作数后的除号。条件语句后的斜线也能开启正则。
            let operand = prev == ")"
                || prev == "]"
                || prev.ends_with(|c: char| c.is_ascii_alphanumeric() || c == '_');
            let keywords = [
                "return",
                "throw",
                "case",
                "yield",
                "void",
                "typeof",
                "delete",
                "await",
                "in",
                "of",
                "else",
                "do",
                "new",
                "instanceof",
                "break",
                "continue",
            ];
            if !operand || after_control || keywords.contains(&prev) {
                return None;
            }
        }
        after_control = match s {
            "(" => {
                controls.push(matches!(
                    prev,
                    "if" | "for" | "while" | "with" | "switch" | "catch"
                ));
                false
            }
            ")" => controls.pop()?,
            _ => false,
        };
        out.push(token);
        prev = s;
    }
    controls.is_empty().then_some(out)
}

fn single_digit(word: &str) -> bool {
    let digits = word.as_bytes();
    digits.len() > 1
        && digits[digits.len() - 1].is_ascii_digit()
        && digits[..digits.len() - 1].iter().all(|b| *b == b'0')
}

type Edit = (Range<usize>, &'static str);

// ---- 指数衰减。只给 Math.exp 的完整负偶次幂参数加括号。 ----
// JavaScript 禁止把负号直接放在幂的左侧。先算幂，再取负，保留衰减方向。
// 不猜测普通负底数、连乘或组合曲线的运算顺序。
fn decay_power(parts: &[Match<'_>]) -> Option<Range<usize>> {
    let mut terms = parts.iter();
    for expected in ["Math", ".", "exp", "(", "-", "("] {
        if terms.next()?.as_str() != expected {
            return None;
        }
    }
    let mut depth = 1;
    for term in terms.by_ref().take(48) {
        match term.as_str() {
            "(" => depth += 1,
            ")" => depth -= 1,
            _ => continue,
        }
        if depth == 0 {
            break;
        }
    }
    let (first, second, power) = (terms.next()?, terms.next()?, terms.next()?);
    (depth == 0
        && first.as_str() == "*"
        && second.as_str() == "*"
        && first.end() == second.start()
        && matches!(power.as_str(), "2" | "4")
        && terms.next()?.as_str() == ")")
        .then(|| parts[5].start()..power.end())
}

// 只更名最外层声明和直接调用。遇到参数遮蔽或传递函数值就退出。
fn rename(
    parts: &[Match<'_>],
    name: &str,
    alias: &'static str,
    edits: &mut Vec<Edit>,
) -> Option<()> {
    let at = |i: usize| parts.get(i).map_or("", |t| t.as_str());
    let (mut depth, mut declared, mut called, mut browser) = (0usize, false, false, false);
    let mut args = Vec::new();
    for (i, token) in parts.iter().enumerate() {
        let word = token.as_str();
        let prev = at(i.wrapping_sub(1));
        match word {
            // 方法简写也形如 document(...)，但后面紧跟方法体。
            "(" => args.push(prev == name && at(i.wrapping_sub(2)) != "function"),
            ")" if args.pop()? && at(i + 1) == "{" => return None,
            "{" => depth += 1,
            "}" => depth = depth.checked_sub(1)?,
            _ if word.starts_with('\x60') && word.contains("\x24{") && word.contains(name) => {
                return None;
            }
            _ => {}
        }
        if word != name || prev == "." {
            continue;
        }
        match at(i + 1) {
            "." => match (name, at(i + 2)) {
                (
                    "document",
                    "getElementById" | "createElement" | "fonts" | "querySelector" | "body",
                )
                | ("window", "SipStage" | "__sipVideoSeek") => browser = true,
                _ => return None,
            },
            "(" => {
                if prev == "function" {
                    if declared || depth != 0 || !matches!(at(i.wrapping_sub(2)), "" | ";" | "}") {
                        return None;
                    }
                    declared = true;
                } else {
                    called = true;
                }
                edits.push((token.range(), alias));
            }
            _ => return None,
        }
    }
    (depth == 0 && declared && called && browser).then_some(())
}

pub(super) fn repair(raw: &str) -> Option<String> {
    let range = script(raw)?;
    let parts = tokens(raw.get(range.clone())?)?;
    let at = |i: usize| parts.get(i).map_or("", |t| t.as_str());
    if !parts.iter().any(|t| t.as_str() == "__sipVideoSeek") {
        return None;
    }
    let mut edits = Vec::new();
    for (i, token) in parts.iter().enumerate() {
        let prev = at(i.wrapping_sub(1));
        let next = at(i + 1);
        if token.as_str() == "Math"
            && prev != "."
            && let Some(span) = decay_power(&parts[i..])
        {
            edits.push((span.start..span.start, "("));
            edits.push((span.end..span.end, ")"));
        }
        // 只去掉个位数前的零。不猜测有八进制歧义的写法。
        if single_digit(token.as_str())
            && prev.len() == 1
            && "([=,:?+-*/%<>".contains(prev)
            && (next.is_empty() || (next.len() == 1 && ")]},;:?+-*/%<>".contains(next)))
        {
            edits.push((token.start()..token.end() - 1, ""));
        }
    }
    for (name, alias) in [
        ("document", "__sipStageDrawDocument"),
        ("window", "__sipStageDrawWindow"),
    ] {
        if !parts
            .windows(2)
            .any(|w| w[0].as_str() == "function" && w[1].as_str() == name)
        {
            continue;
        }
        if raw.contains(alias) {
            return None;
        }
        rename(&parts, name, alias, &mut edits)?;
    }
    if edits.is_empty() || edits.len() > 64 {
        return None;
    }
    edits.sort_unstable_by_key(|(span, _)| span.start);
    let mut result = raw.to_string();
    for (span, replacement) in edits.into_iter().rev() {
        result.replace_range(
            range.start + span.start..range.start + span.end,
            replacement,
        );
    }
    Some(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(body: &str) -> String {
        format!(
            "<html><style>.x{{color:#007;}}</style><body>+09</body>\
            <script>(()=>{{ 'use strict';{body}\nwindow.__sipVideoSeek=paint; }})();</script></html>"
        )
    }

    #[test]
    fn keeps_the_canvas_and_only_renames_the_draw_function() {
        let raw = page(
            r#"const ctx = document.getElementById('🎞');
            function document(x) { ctx.fillText("document(07)",x,0) }
            function paint(t) { obj.document(t);document (t+07); }
            document.fonts.load('30px PingFang');"#,
        );
        let expected = raw
            .replace("function document(", "function __sipStageDrawDocument(")
            .replace("document (t+07)", "__sipStageDrawDocument (t+7)");
        assert_eq!(repair(&raw).as_ref(), Some(&expected));
        assert!(repair(&expected).is_none());
    }

    #[test]
    fn supports_a_second_global_and_a_plain_strict_script() {
        let raw = r#"<SCRIPT>"use strict";function window(t){return t/2}
            function paint(t){return window(t)}
            window.__sipVideoSeek=paint;</SCRIPT>"#;
        let expected = raw.replace("window(t)", "__sipStageDrawWindow(t)");
        assert_eq!(repair(raw).as_ref(), Some(&expected));
    }

    #[test]
    fn leaves_visible_numbers_colors_properties_decimals_and_exponents_unchanged() {
        let raw = page(
            r##"// +03  标签
            const id03='03',s="a\"+03", col="#008", tpl=`+03 ${n}`;
            const values=[.03,0.03,30.03,1e-03,2.E+06,0x03,0b01,0o04];
            /* +01 */ function paint(t){return (t+09)/(2+006)}
        "##,
        );
        assert_eq!(
            repair(&raw),
            Some(raw.replace("(t+09)/(2+006)", "(t+9)/(2+6)"))
        );
        for value in [
            "010", "01.01", "03n", "03e5", "id03", "2_03", "1.25E-02", "1e+03",
        ] {
            assert!(
                repair(&page(&format!("const x={value};"))).is_none(),
                "{value}"
            );
        }
    }

    #[test]
    fn fixes_only_the_sign_of_a_complete_exponential_decay() {
        let raw = page(
            r#"function paint(t){
                const x=Math.exp(-((t-a)/.05)**4);
                return x + Math.exp( - (shift(t)) ** 2 );
            }"#,
        );
        let expected = raw
            .replace("-((t-a)/.05)**4", "-(((t-a)/.05)**4)")
            .replace("- (shift(t)) ** 2", "- ((shift(t)) ** 2)");
        assert_eq!(repair(&raw), Some(expected.clone()));
        assert!(repair(&expected).is_none());
    }

    #[test]
    fn skips_other_powers_and_read_only_text() {
        for expr in [
            "Math.exp((-(t))**2)",
            "Math.exp(-(t)**3)",
            "Math.exp(-(t)**p)",
            "Math.exp(-(t)**2 + a)",
            "Math.exp(-(t)**2**4)",
            "Math.exp(-(t)+(a)**2)",
            "Math.exp(-(t) * * 4)",
            "Math.exp(-(t)*t)",
            "obj.Math.exp(-(t)**2)",
            "Math.sin(-(t)**4)",
            "-(t)**4",
            "'Math.exp(-(t)**2)'",
            "1 /* Math.exp(-(t)**2) */",
        ] {
            assert!(
                repair(&page(&format!("const x={expr};"))).is_none(),
                "{expr}"
            );
        }
    }

    #[test]
    fn skips_interpolated_font_names_and_path_math() {
        let raw = page(
            r#"const mask = `${bold?'900':'400'} ${Math.ceil(h/7)}px`;
            function paint(t){return t-02}"#,
        );
        assert_eq!(repair(&raw), Some(raw.replace("t-02", "t-2")));
    }

    #[test]
    fn declines_ambiguous_scopes_and_indirect_references() {
        for extra in [
            "const unused=__sipStageDrawDocument;",
            "const ui={document(t){return t}}; ui.document(0);",
            "eval('document()');",
            "const draw=document;",
            "function f(document){}",
            "function nested(){function document(){}}",
            "document.cache=1;",
            "const caption=`${document(1)}`;",
        ] {
            let raw = page(&format!(
                "function document(){{}} document.createElement('canvas');document();{extra}"
            ));
            assert!(repair(&raw).is_none(), "{extra}");
        }
        for code in [
            "function document(){} document();",
            "function document(){} document.fonts;",
            "const f=function document(){};document.body;document();",
            "function paint(){function document(){} document.body;document();}",
        ] {
            assert!(repair(&page(code)).is_none(), "{code}");
        }
    }

    #[test]
    fn unsupported_scripts_get_no_candidate() {
        let src = page("const n=04;");
        for raw in [
            src.replace("use strict", "sloppy"),
            src.replace("<script>", "<script type='module'>"),
            src.replace("__sipVideoSeek", "tick"),
            format!("{src}<script></script>"),
            page("const r=/n+03/;"),
            page("if (x instanceof /a+03/g) {}"),
            page("if (ok) /n+03/g.test(s);"),
            page("function f(){return /n+03/}"),
            page("const v=`${fn(`+03`)}`;"),
            page("const n=04; const cut='abc;"),
            page("const n=04;const \u{005c}u0072=1;"),
            page(&"const n=04;".repeat(65)),
            page(&" ".repeat(256 * 1024)),
        ] {
            assert!(repair(&raw).is_none(), "{:.120}", raw);
        }
    }
}
