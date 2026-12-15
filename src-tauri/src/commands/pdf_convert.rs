//! PDF 转图片 / Word / Excel / PPT。
//!
//! 图片与 PPT 走 Core Graphics 栅格化（保真），Word 走文本抽取（可编辑），
//! Excel 把每页文本按行/列还原成表格（近似）。

use lopdf::Document;
use std::path::{Path, PathBuf};

use super::ooxml;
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
    // 页数直接问 pdfium：不再用 lopdf 解析整份 PDF（那会把所有内容流也读进内存）
    let renderer = render::PageRenderer::open(Path::new(&path), scale.unwrap_or(2.0))?;
    let pages = parse_pages(range.as_deref().unwrap_or("all"), renderer.total())?;

    let dir = PathBuf::from(&out_dir);
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建输出目录失败: {e}"))?;

    // 只渲染请求的页码，渲一页写一页，位图随即释放
    let stem = stem_of(&path);
    let mut outs = Vec::new();

    for page_no in pages {
        let page = renderer.render(page_no)?;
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
    // 先渲第一页拿幻灯片尺寸，其余页面在写包时按需渲、按需写
    let renderer = render::PageRenderer::open(Path::new(&path), scale.unwrap_or(2.0))?;
    let pages = parse_pages(range.as_deref().unwrap_or("all"), renderer.total())?;
    if pages.is_empty() {
        return Err("没有导出任何页面".into());
    }
    let effective = renderer.scale();
    let first = renderer.render(pages[0])?;
    let page_w_pt = first.width as f64 / effective;
    let page_h_pt = first.height as f64 / effective;
    let mut first_png = Some(first.png);

    ensure_parent(&out)?;
    ooxml::write_pptx(
        Path::new(&out),
        pages.len(),
        page_w_pt,
        page_h_pt,
        |index| {
            if index == 0 {
                return first_png
                    .take()
                    .ok_or_else(|| "第 1 页被重复读取".to_string());
            }
            Ok(renderer.render(pages[index])?.png)
        },
    )?;
    Ok(pages.len())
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

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::{dictionary, Document as Lopdf, Object};

    fn tmpdir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("devkit-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 造一份多页空白 PDF；`oversized` 指定的页码给一个宽高远超位图上限的页面，
    /// 让 pdfium 渲染它必然失败——用来证明没被请求的页面不会被碰。
    fn build_pdf(path: &Path, pages: usize, oversized: Option<usize>) {
        let mut doc = Lopdf::with_version("1.5");
        let pages_id = doc.new_object_id();
        let mut kids = Vec::new();
        for i in 1..=pages {
            let (w, h) = if oversized == Some(i) { (90000, 90000) } else { (595, 842) };
            let media = Object::Array(vec![
                Object::Integer(0),
                Object::Integer(0),
                Object::Integer(w),
                Object::Integer(h),
            ]);
            let id = doc.add_object(dictionary! {
                "Type" => "Page",
                "Parent" => pages_id,
                "MediaBox" => media,
                "Resources" => dictionary! {},
            });
            kids.push(Object::Reference(id));
        }
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => kids,
                "Count" => pages as i64,
            }),
        );
        let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", catalog);
        doc.save(path).unwrap();
    }

    fn png_size(path: &Path) -> (u32, u32) {
        let bytes = std::fs::read(path).unwrap();
        assert_eq!(&bytes[1..4], b"PNG", "不是 PNG: {}", path.display());
        let w = u32::from_be_bytes(bytes[16..20].try_into().unwrap());
        let h = u32::from_be_bytes(bytes[20..24].try_into().unwrap());
        (w, h)
    }

    #[test]
    fn exports_only_requested_pages() {
        let dir = tmpdir("pdf-pages");
        let pdf = dir.join("sample.pdf");
        build_pdf(&pdf, 5, None);

        let outs = pdf_to_images(
            pdf.to_string_lossy().to_string(),
            dir.to_string_lossy().to_string(),
            Some("2-3".into()),
            Some(1.0),
        )
        .expect("导出第 2~3 页");

        assert_eq!(outs.len(), 2, "{outs:?}");
        let names: Vec<String> = outs
            .iter()
            .map(|p| Path::new(p).file_name().unwrap().to_string_lossy().to_string())
            .collect();
        assert_eq!(names, vec!["sample-p02.png", "sample-p03.png"]);
        for out in &outs {
            assert_eq!(png_size(Path::new(out)), (595, 842), "{out}");
        }
    }

    #[test]
    fn pptx_slides_match_requested_pages() {
        let dir = tmpdir("pdf-pptx");
        let pdf = dir.join("deck.pdf");
        let pptx = dir.join("deck.pptx");
        build_pdf(&pdf, 6, None);

        let count = pdf_to_pptx(
            pdf.to_string_lossy().to_string(),
            pptx.to_string_lossy().to_string(),
            Some("2-4".into()),
            Some(1.0),
        )
        .expect("转 3 页幻灯片");
        assert_eq!(count, 3);

        let zip = zip::ZipArchive::new(std::fs::File::open(&pptx).unwrap()).unwrap();
        let names: Vec<String> = zip.file_names().map(|n| n.to_string()).collect();
        assert_eq!(names.iter().filter(|n| n.starts_with("ppt/slides/slide")).count(), 3);
        assert_eq!(names.iter().filter(|n| n.starts_with("ppt/media/image")).count(), 3);
    }

    /// 内容密的 PDF：每页画 2000 个不同灰度的方块，PNG 不会压缩到只剩几 KB
    fn build_dense_pdf(path: &Path, pages: usize) {
        let mut doc = Lopdf::with_version("1.5");
        let pages_id = doc.new_object_id();
        let mut kids = Vec::new();
        for p in 0..pages {
            let mut seed = 0x9e37_79b9u64 ^ (p as u64 + 1) * 2_654_435_761;
            let mut next = || {
                seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                (seed >> 33) as f64 / (u32::MAX as f64 / 2.0)
            };
            let mut ops = String::new();
            for _ in 0..2500 {
                let (x, y, g) = (next() * 590.0, next() * 836.0, next());
                ops.push_str(&format!("{g:.4} g\n{x:.1} {y:.1} 1.2 1.2 re f\n"));
            }
            let content = doc.add_object(lopdf::Stream::new(dictionary! {}, ops.into_bytes()));
            let media = Object::Array(vec![
                Object::Integer(0),
                Object::Integer(0),
                Object::Integer(595),
                Object::Integer(842),
            ]);
            let id = doc.add_object(dictionary! {
                "Type" => "Page",
                "Parent" => pages_id,
                "MediaBox" => media,
                "Resources" => dictionary! {},
                "Contents" => content,
            });
            kids.push(Object::Reference(id));
        }
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => kids,
                "Count" => pages as i64,
            }),
        );
        let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", catalog);
        doc.save(path).unwrap();
    }

    /// 统计 Rust 侧实时驻留字节的分配器（pdfium 的 C++ 堆不走这里，但它每页
    /// 顶点位图在新旧实现里都是渲完即弃，不影响"随页数线性增长的那部分"）
    struct Counting;

    static LIVE: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    static PEAK: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

    unsafe impl std::alloc::GlobalAlloc for Counting {
        unsafe fn alloc(&self, layout: std::alloc::Layout) -> *mut u8 {
            let ptr = unsafe { std::alloc::System.alloc(layout) };
            if !ptr.is_null() {
                let cur = LIVE.fetch_add(layout.size(), std::sync::atomic::Ordering::SeqCst) + layout.size();
                PEAK.fetch_max(cur, std::sync::atomic::Ordering::SeqCst);
            }
            ptr
        }

        unsafe fn dealloc(&self, ptr: *mut u8, layout: std::alloc::Layout) {
            LIVE.fetch_sub(layout.size(), std::sync::atomic::Ordering::SeqCst);
            unsafe { std::alloc::System.dealloc(ptr, layout) }
        }
    }

    #[global_allocator]
    static ALLOC: Counting = Counting;

    /// 跑一段代码，返回它让 Rust 堆多驻留的峰值字节数
    fn peak_live_bytes(f: impl FnOnce()) -> usize {
        use std::sync::atomic::Ordering;
        let base = LIVE.load(Ordering::SeqCst);
        PEAK.store(base, Ordering::SeqCst);
        f();
        PEAK.load(Ordering::SeqCst).saturating_sub(base)
    }

    /// 手动跑的留证用例：转换峰值不再随页数增长。
    ///   cargo test --lib requested_pages_do_not_keep_whole_document_in_memory -- --ignored --nocapture
    #[test]
    #[ignore = "手动跑：内存峰值对拍"]
    fn requested_pages_do_not_keep_whole_document_in_memory() {
        let dir = tmpdir("pdf-mem");

        // 旧做法：lopdf 解析整本 + 整本渲进 Vec，只取前两页
        let big = dir.join("big.pdf");
        build_dense_pdf(&big, 40);
        let old_bytes = peak_live_bytes(|| {
            let doc = Document::load(&big).unwrap();
            let picked = parse_pages("all", doc.get_pages().len() as u32).unwrap();
            let renderer = render::PageRenderer::open(&big, 2.0).unwrap();
            let mut all: Vec<Vec<u8>> = Vec::with_capacity(picked.len());
            for page_no in picked {
                all.push(renderer.render(page_no).unwrap().png);
            }
            assert!(!all[0].is_empty());
        });

        // 新做法：40 页里只要 2 页
        let new_big = peak_live_bytes(|| {
            let outs = pdf_to_images(
                big.to_string_lossy().to_string(),
                dir.to_string_lossy().to_string(),
                Some("1-2".into()),
                Some(2.0),
            )
            .expect("导出 2 页");
            assert_eq!(outs.len(), 2);
        });

        // 同样的新做法，只是文档只有 10 页：峰值应当基本不变
        let small = dir.join("small.pdf");
        build_dense_pdf(&small, 10);
        let new_small = peak_live_bytes(|| {
            let outs = pdf_to_images(
                small.to_string_lossy().to_string(),
                dir.to_string_lossy().to_string(),
                Some("1-2".into()),
                Some(2.0),
            )
            .expect("导出 2 页");
            assert_eq!(outs.len(), 2);
        });

        println!(
            "40 页：旧做法峰值 {:.2} MB / 新做法 {:.2} MB；10 页新做法 {:.2} MB",
            old_bytes as f64 / 1048576.0,
            new_big as f64 / 1048576.0,
            new_small as f64 / 1048576.0
        );
        // 峰值只跟"一页的位图"有关，跟整本页数无关
        assert!(
            new_big < new_small * 3 / 2 + 2 * 1048576,
            "新做法峰值不应随页数增长：10 页 {new_small}，40 页 {new_big}"
        );
        assert!(new_big * 3 / 2 < old_bytes, "整本驻留的旧做法应明显更高");
    }

    #[test]
    fn unrelated_broken_page_does_not_fail_export() {
        // 第 4 页宽高 90000pt，几乎不可能渲染成功；只要没请求它就不该被碰
        let dir = tmpdir("pdf-broken");
        let pdf = dir.join("broken.pdf");
        build_pdf(&pdf, 4, Some(4));

        let outs = pdf_to_images(
            pdf.to_string_lossy().to_string(),
            dir.to_string_lossy().to_string(),
            Some("1-2".into()),
            Some(1.0),
        )
        .expect("只导出 1~2 页，不应受第 4 页影响");
        assert_eq!(outs.len(), 2);

        let err = pdf_to_images(
            pdf.to_string_lossy().to_string(),
            dir.to_string_lossy().to_string(),
            Some("4".into()),
            Some(1.0),
        )
        .expect_err("请求第 4 页本身应当失败");
        assert!(err.contains("第 4 页"), "{err}");
    }
}
