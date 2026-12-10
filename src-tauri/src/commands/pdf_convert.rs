//! PDF 转图片 / Word / Excel / PPT。
//!
//! 图片与 PPT 走 Core Graphics 栅格化（保真），Word 走文本抽取（可编辑），
//! Excel 把每页文本按行/列还原成表格（近似）。

use lopdf::Document;
use std::path::{Path, PathBuf};

use super::ooxml::{self, SlideImage};
use super::pdf::parse_pages;
use super::render;

fn stem_of(path: &str) -> String {
    Path::new(path)
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "document".into())
}

fn ensure_parent(path: &str) -> Result<(), String> {
    if let Some(parent) = Path::new(path).parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建输出目录失败: {e}"))?;
        }
    }
    Ok(())
}

/// PDF → 每页一张 PNG，返回生成的文件路径
#[tauri::command]
pub fn pdf_to_images(
    path: String,
    out_dir: String,
    range: Option<String>,
    scale: Option<f64>,
) -> Result<Vec<String>, String> {
    let doc = Document::load(&path).map_err(|e| format!("解析 PDF 失败: {e}"))?;
    let total = doc.get_pages().len();
    let pages = parse_pages(range.as_deref().unwrap_or("all"), total as u32)?;
    let scale = scale.unwrap_or(2.0);

    let dir = PathBuf::from(&out_dir);
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建输出目录失败: {e}"))?;

    let rendered = render::render_pages(Path::new(&path), scale)?;
    let stem = stem_of(&path);
    let mut outs = Vec::new();

    for page_no in pages {
        let index = (page_no - 1) as usize;
        let Some(page) = rendered.get(index) else {
            continue;
        };
        let file = dir.join(format!("{stem}-p{page_no:02}.png"));
        std::fs::write(&file, &page.png).map_err(|e| format!("写入图片失败: {e}"))?;
        outs.push(file.to_string_lossy().to_string());
    }

    if outs.is_empty() {
        return Err("没有导出任何页面".into());
    }
    Ok(outs)
}

/// PDF → PPTX：每页一张整屏图片，幻灯片尺寸与页面一致
#[tauri::command]
pub fn pdf_to_pptx(path: String, out: String, range: Option<String>, scale: Option<f64>) -> Result<usize, String> {
    let doc = Document::load(&path).map_err(|e| format!("解析 PDF 失败: {e}"))?;
    let total = doc.get_pages().len();
    let pages = parse_pages(range.as_deref().unwrap_or("all"), total as u32)?;
    let scale = scale.unwrap_or(2.0);

    let rendered = render::render_pages(Path::new(&path), scale)?;
    let mut picked: Vec<&render::RenderedPage> = Vec::new();
    for page_no in &pages {
        if let Some(page) = rendered.get((*page_no - 1) as usize) {
            picked.push(page);
        }
    }
    if picked.is_empty() {
        return Err("没有导出任何页面".into());
    }

    // 幻灯片尺寸取第一页（点 = 像素 / scale）
    let page_w_pt = picked[0].width as f64 / scale;
    let page_h_pt = picked[0].height as f64 / scale;
    let slides: Vec<SlideImage> = picked
        .iter()
        .map(|p| SlideImage {
            width: p.width,
            height: p.height,
            png: &p.png,
        })
        .collect();

    ensure_parent(&out)?;
    ooxml::write_pptx(Path::new(&out), &slides, page_w_pt, page_h_pt)?;
    Ok(slides.len())
}

/// PDF → DOCX：抽取每页文本，页间分页
#[tauri::command]
pub fn pdf_to_docx(path: String, out: String, range: Option<String>) -> Result<usize, String> {
    let doc = Document::load(&path).map_err(|e| format!("解析 PDF 失败: {e}"))?;
    let total = doc.get_pages().len();
    let pages = parse_pages(range.as_deref().unwrap_or("all"), total as u32)?;

    let mut texts = Vec::with_capacity(pages.len());
    let mut chars = 0usize;
    for page_no in &pages {
        let text = doc
            .extract_text(&[*page_no])
            .unwrap_or_default()
            .replace('\u{0}', "");
        chars += text.trim().chars().count();
        texts.push(text);
    }

    if chars == 0 {
        return Err("这份 PDF 没有可提取的文字（多半是扫描件或纯图片）。转 Word 会得到空白文档，建议改用「转 PPT」或「转图片」保留原样。".into());
    }

    ensure_parent(&out)?;
    ooxml::write_docx(Path::new(&out), &texts)?;
    Ok(texts.len())
}

/// 把一行文本拆成列：优先 Tab，其次 2 个以上空格
fn split_cells(line: &str) -> Vec<String> {
    let raw: Vec<String> = if line.contains('\t') {
        line.split('\t').map(|s| s.trim_end().to_string()).collect()
    } else {
        // 连续 2+ 空格视为列分隔
        let mut cells = Vec::new();
        let mut current = String::new();
        let mut spaces = 0;
        for ch in line.chars() {
            if ch == ' ' {
                spaces += 1;
                current.push(ch);
            } else {
                if spaces >= 2 {
                    cells.push(current.trim_end().to_string());
                    current = String::new();
                }
                spaces = 0;
                current.push(ch);
            }
        }
        cells.push(current.trim_end().to_string());
        cells
    };
    let mut cells: Vec<String> = raw.into_iter().map(|c| c.trim().to_string()).collect();
    // 末尾空列去掉，中间的空列保留列位
    while cells.last().map(|c| c.is_empty()).unwrap_or(false) {
        cells.pop();
    }
    cells
}

/// PDF → XLSX：每页一个工作表，按行还原
#[tauri::command]
pub fn pdf_to_xlsx(path: String, out: String, range: Option<String>) -> Result<usize, String> {
    use rust_xlsxwriter::{Format, Workbook};

    let doc = Document::load(&path).map_err(|e| format!("解析 PDF 失败: {e}"))?;
    let total = doc.get_pages().len();
    let pages = parse_pages(range.as_deref().unwrap_or("all"), total as u32)?;

    let mut wb = Workbook::new();
    let bold = Format::new().set_bold();
    let mut used = 0usize;

    for page_no in &pages {
        let text = doc.extract_text(&[*page_no]).unwrap_or_default();
        let rows: Vec<Vec<String>> = text
            .lines()
            .filter(|l| !l.trim().is_empty())
            .map(split_cells)
            .filter(|cells| !cells.is_empty())
            .collect();
        if rows.is_empty() {
            continue;
        }

        let ws = wb.add_worksheet();
        let _ = ws.set_name(&format!("第{page_no}页"));
        for (r, row) in rows.iter().enumerate() {
            for (c, cell) in row.iter().enumerate() {
                if cell.is_empty() {
                    continue;
                }
                let (r, c) = (r as u32, c as u16);
                if r == 0 {
                    let _ = ws.write_string_with_format(r, c, cell, &bold);
                } else {
                    let _ = ws.write_string(r, c, cell);
                }
            }
        }
        let _ = ws.set_column_width(0, 30);
        used += 1;
    }

    if used == 0 {
        return Err("这份 PDF 没有可提取的文字（多半是扫描件或纯图片），建议改用「转 Excel」以外的图片/PPT 方式保留原样。".into());
    }

    ensure_parent(&out)?;
    wb.save(&out).map_err(|e| format!("保存表格失败: {e}"))?;
    Ok(used)
}