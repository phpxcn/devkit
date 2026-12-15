//! Markdown 转 PDF：用内置 Typst 排版引擎生成，不依赖任何外部程序。
//!
//! 流程：Markdown -(comrak)-> 抽象语法树 -> 生成 Typst 源码 -> Typst 编译 -> PDF。
//! 中文字体从系统字体目录按平台候选加载，编译时嵌入 PDF，因此换机器打开也不会掉字。

use std::fmt::Write as _;
use std::path::PathBuf;
use std::sync::OnceLock;

use comrak::nodes::{AstNode, NodeValue};
use comrak::{parse_document, Arena, Options};
use typst_embed::{render_pdf, FontSet, Project, RenderEnvironment, RenderError};

/// 在不同平台上找一个可用的中文字体（族名 + 字体文件）
fn font_candidates() -> &'static [(&'static str, &'static str)] {
    if cfg!(target_os = "macos") {
        &[
            ("Hiragino Sans GB", "/System/Library/Fonts/Hiragino Sans GB.ttc"),
            ("PingFang SC", "/System/Library/Fonts/PingFang.ttc"),
            ("Songti SC", "/System/Library/Fonts/Supplemental/Songti.ttc"),
        ]
    } else if cfg!(target_os = "windows") {
        &[
            ("Microsoft YaHei", r"C:\Windows\Fonts\msyh.ttc"),
            ("SimHei", r"C:\Windows\Fonts\simhei.ttf"),
            ("SimSun", r"C:\Windows\Fonts\simsun.ttc"),
        ]
    } else {
        &[
            (
                "Noto Sans CJK SC",
                "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
            ),
            (
                "Noto Sans CJK SC",
                "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
            ),
            (
                "WenQuanYi Micro Hei",
                "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
            ),
        ]
    }
}

/// 选中的中文字体：只记族名和路径，字体字节按需读一次
struct CjkFont {
    family: &'static str,
    path: &'static str,
}

/// 只探一次候选字体（看文件是否存在、体积是否可接受），不读内容。
///
/// 之前每次导出都要 `fs::read` 一整份字体（macOS 的 Hiragino 有 22MB），
/// 仅仅为了拿族名。
fn cjk_font() -> Option<&'static CjkFont> {
    static FONT: OnceLock<Option<CjkFont>> = OnceLock::new();
    FONT
        .get_or_init(|| {
            font_candidates().iter().find_map(|(family, path)| {
                let meta = std::fs::metadata(path).ok()?;
                // 超大字体集合（>40MB）解析太慢，跳过
                if meta.is_file() && meta.len() < 40 * 1024 * 1024 {
                    Some(CjkFont { family, path })
                } else {
                    None
                }
            })
        })
        .as_ref()
}

fn render_env() -> Result<&'static RenderEnvironment, String> {
    static ENV: OnceLock<Option<RenderEnvironment>> = OnceLock::new();
    let env = ENV.get_or_init(|| {
        // 字体字节只在建环境时读一次，之后由 Typst 的字体簿持有
        let font = cjk_font()?;
        let bytes = std::fs::read(font.path).ok()?;
        RenderEnvironment::builder()
            .font_set(FontSet::bundled_plus_font_files(vec![bytes]))
            .build()
            .ok()
    });
    env.as_ref()
        .ok_or_else(|| "未找到可用的中文字体，无法生成 PDF".to_string())
}

fn esc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '*' | '_' | '#' | '$' | '[' | ']' | '\\' | '<' | '>' | '@' | '~' | '`' => {
                out.push('\\');
                out.push(c);
            }
            _ => out.push(c),
        }
    }
    out
}

fn inline<'a>(node: &'a AstNode<'a>) -> String {
    let mut out = String::new();
    for child in node.children() {
        let data = child.data.borrow();
        match &data.value {
            NodeValue::Text(t) => out.push_str(&esc(t)),
            NodeValue::SoftBreak => out.push(' '),
            NodeValue::LineBreak => out.push_str(" \\ "),
            NodeValue::Code(c) => {
                out.push_str("#raw(\"");
                out.push_str(&c.literal.replace('\\', "\\\\").replace('"', "\\\""));
                out.push_str("\")");
            }
            NodeValue::Strong(_) => {
                let _ = write!(out, "#strong[{}]", inline(child));
            }
            NodeValue::Emph(_) => {
                let _ = write!(out, "#emph[{}]", inline(child));
            }
            NodeValue::Strikethrough(_) => {
                let _ = write!(out, "#strike[{}]", inline(child));
            }
            NodeValue::Link(l) => {
                let _ = write!(out, "#link(\"{}\")[{}]", l.url, inline(child));
            }
            NodeValue::Image(i) => {
                let _ = write!(out, "#emph[[图片：{}]]", esc(&i.url));
            }
            _ => out.push_str(&inline(child)),
        }
    }
    out
}

fn table<'a>(node: &'a AstNode<'a>) -> String {
    let mut rows: Vec<Vec<String>> = Vec::new();
    for row in node.children() {
        let mut cells = Vec::new();
        for cell in row.children() {
            cells.push(inline(cell).trim().to_string());
        }
        rows.push(cells);
    }
    let cols = rows.iter().map(|r| r.len()).max().unwrap_or(1);
    let mut out = String::new();
    let _ = write!(
        out,
        "#table(\n  columns: {cols},\n  align: left,\n  inset: 6pt,\n"
    );
    for (ri, row) in rows.iter().enumerate() {
        for ci in 0..cols {
            let cell = row.get(ci).cloned().unwrap_or_default();
            if ri == 0 {
                let _ = write!(out, "  [*{cell}*],\n");
            } else {
                let _ = write!(out, "  [{cell}],\n");
            }
        }
    }
    out.push_str(")\n");
    out
}

fn block<'a>(node: &'a AstNode<'a>, out: &mut String, indent: usize) {
    let pad = "  ".repeat(indent);
    for child in node.children() {
        let data = child.data.borrow();
        match &data.value {
            NodeValue::Document => {
                drop(data);
                block(child, out, indent);
            }
            NodeValue::Heading(h) => {
                let level = h.level.clamp(1, 4);
                let _ = writeln!(
                    out,
                    "{}#heading(level: {level})[{}]",
                    pad,
                    inline(child).trim()
                );
                out.push('\n');
            }
            NodeValue::Paragraph => {
                let text = inline(child).trim().to_string();
                if !text.is_empty() {
                    let _ = writeln!(out, "{pad}{text}");
                    out.push('\n');
                }
            }
            NodeValue::CodeBlock(cb) => {
                let lang = cb.info.split_whitespace().next().unwrap_or("");
                let fence = "```";
                let _ = writeln!(out, "{pad}{fence}{lang}");
                out.push_str(&cb.literal);
                if !cb.literal.ends_with('\n') {
                    out.push('\n');
                }
                let _ = writeln!(out, "{fence}");
                out.push('\n');
            }
            NodeValue::List(_) => {
                let ordered = matches!(
                    &data.value,
                    NodeValue::List(l) if l.list_type == comrak::nodes::ListType::Ordered
                );
                let marker = if ordered { "+" } else { "-" };
                drop(data);
                for item in child.children() {
                    let mut item_text = String::new();
                    for part in item.children() {
                        let pd = part.data.borrow();
                        if matches!(pd.value, NodeValue::Paragraph) {
                            drop(pd);
                            item_text.push_str(inline(part).trim());
                        } else {
                            drop(pd);
                            if !item_text.is_empty() {
                                item_text.push('\n');
                            }
                            let mut sub = String::new();
                            block(part, &mut sub, indent + 1);
                            item_text.push_str(sub.trim_end());
                        }
                    }
                    let _ = writeln!(out, "{pad}{marker} {item_text}");
                }
                out.push('\n');
            }
            NodeValue::BlockQuote => {
                let mut sub = String::new();
                drop(data);
                block(child, &mut sub, 0);
                let _ = writeln!(out, "{pad}#quote(block: true, attribution: none)[{sub}]");
                out.push('\n');
            }
            NodeValue::ThematicBreak(_) => {
                let _ = writeln!(out, "{pad}#line(length: 100%, stroke: 0.5pt + luma(200))");
                out.push('\n');
            }
            NodeValue::Table(_) => {
                drop(data);
                let t = table(child);
                let _ = writeln!(out, "{pad}{t}");
                out.push('\n');
            }
            // 内嵌 HTML 不做处理，避免把标签原样印到纸上
            NodeValue::HtmlBlock(_) => {}
            _ => {
                drop(data);
                block(child, out, indent);
            }
        }
    }
}

/// Markdown 源码转 Typst 源码（含页面与字体样式）
pub fn markdown_to_typst(md: &str, page_size: &str, cjk: &str) -> String {
    let arena = Arena::new();
    let mut opts = Options::default();
    opts.extension.table = true;
    opts.extension.strikethrough = true;
    opts.extension.autolink = true;
    opts.extension.tasklist = true;
    let doc = parse_document(&arena, md, &opts);

    let mut body = String::new();
    block(doc, &mut body, 0);

    let paper = match page_size {
        "Letter" => "us-letter",
        "Legal" => "us-legal",
        "A5" => "a5",
        _ => "a4",
    };

    format!(
        r#"#set page(paper: "{paper}", margin: (x: 20mm, top: 18mm, bottom: 20mm))
#set text(font: ("{cjk}", "Libertinus Serif"), size: 10.5pt, lang: "zh", region: "cn")
#set par(leading: 0.72em, spacing: 1.1em, justify: true)
#set heading(numbering: none)
#show heading: it => block(it, above: 1.4em, below: 0.9em)
#show heading.where(level: 1): set text(size: 20pt, weight: "bold")
#show heading.where(level: 2): set text(size: 15.5pt, weight: "bold")
#show heading.where(level: 3): set text(size: 13pt, weight: "bold")
#show heading.where(level: 4): set text(size: 11.5pt, weight: "bold")
#show raw.where(block: true): it => block(
  it,
  width: 100%,
  fill: luma(246),
  inset: (x: 10pt, y: 8pt),
  radius: 3pt,
  above: 0.8em,
  below: 0.8em,
)
#show raw.where(block: false): it => box(
  it,
  fill: luma(242),
  inset: (x: 3pt, y: 0pt),
  radius: 2pt,
)
#show table: set table(stroke: 0.5pt + luma(205))
#show table.cell: set text(size: 10pt)
#show quote.where(block: true): it => block(
  it,
  width: 100%,
  inset: (left: 10pt, y: 2pt),
  stroke: (left: 2pt + luma(190)),
)
#set list(indent: 1.2em, body-indent: 0.6em)
#set enum(indent: 1.2em, body-indent: 0.6em)
#show raw: set text(font: "DejaVu Sans Mono", size: 9pt)

{body}"#
    )
}

fn readable_error(err: RenderError) -> String {
    match err {
        RenderError::Diagnostics(items) => {
            let msg = items
                .iter()
                .map(|d| d.message().to_string())
                .collect::<Vec<_>>()
                .join("；");
            format!("排版失败：{msg}")
        }
        other => format!("排版失败：{other}"),
    }
}

/// Markdown 转 PDF，返回生成的 PDF 路径
#[tauri::command]
pub fn md_to_pdf(markdown: String, page_size: String) -> Result<String, String> {
    if markdown.trim().is_empty() {
        return Err("没有可转换的内容".into());
    }
    let family = cjk_font()
        .ok_or_else(|| {
            "未找到可用的中文字体（macOS 需要 Hiragino/PingFang，Windows 需要微软雅黑）".to_string()
        })?
        .family;
    let env = render_env()?;
    let source = markdown_to_typst(&markdown, &page_size, family);
    let pdf = render_pdf(&Project::from_source(source), env).map_err(readable_error)?;

    let dir = std::env::temp_dir().join("devkit-mdpdf");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建临时目录失败：{e}"))?;
    let out: PathBuf = dir.join(format!("markdown-{}.pdf", std::process::id()));
    std::fs::write(&out, pdf.bytes()).map_err(|e| format!("写入 PDF 失败：{e}"))?;
    Ok(out.to_string_lossy().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_sample_markdown() {
        let md = "# 标题\n\n正文 **加粗** 与 `code`。\n\n- 一\n- 二\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n";
        let family = cjk_font().expect("需要系统中文字体").family;
        let src = markdown_to_typst(md, "A4", family);
        assert!(src.contains("#heading(level: 1)"));
        assert!(src.contains("#table("));
        let env = render_env().expect("env");
        let pdf = render_pdf(&Project::from_source(src), env).expect("render");
        assert!(pdf.bytes().starts_with(b"%PDF"));
    }
}