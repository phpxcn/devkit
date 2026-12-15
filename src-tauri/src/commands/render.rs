//! PDF 页面栅格化：统一走 pdfium（Chromium 同款引擎），三个平台行为一致。
//!
//! 渲染库随安装包分发（`resources/pdfium/`），运行时按「环境变量 → 安装包 Resources →
//! 可执行文件同级 → 开发目录」的顺序查找；找不到就明确报错，不会静默降级。

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use pdfium_render::prelude::*;

pub struct RenderedPage {
    pub width: u32,
    pub height: u32,
    pub png: Vec<u8>,
}

static PDFIUM: OnceLock<Option<Pdfium>> = OnceLock::new();

const MISSING_HINT: &str =
    "找不到 PDF 渲染库 pdfium（安装包里应自带 libpdfium）。可以重装应用，或设置环境变量 DEVKIT_PDFIUM_LIB 指向库文件。";

fn library_candidates() -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();

    if let Ok(custom) = std::env::var("DEVKIT_PDFIUM_LIB") {
        if !custom.trim().is_empty() {
            out.push(PathBuf::from(custom));
        }
    }

    let lib_name = Pdfium::pdfium_platform_library_name();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            // Windows / Linux：库和可执行文件同级，或放在 pdfium/ 子目录
            out.push(dir.join(&lib_name));
            out.push(dir.join("pdfium").join(&lib_name));
            // macOS 应用包：Contents/MacOS/devkit → Contents/Resources/...
            if let Some(contents) = dir.parent() {
                let resources = contents.join("Resources");
                out.push(resources.join("pdfium").join(&lib_name));
                out.push(resources.join("resources").join("pdfium").join(&lib_name));
            }
        }
    }

    // 开发期：直接读仓库里的 resources
    out.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("pdfium")
            .join(&lib_name),
    );

    out
}

fn instance() -> Result<&'static Pdfium, String> {
    let cached = PDFIUM.get_or_init(|| {
        for candidate in library_candidates() {
            if candidate.is_file() {
                if let Ok(bindings) = Pdfium::bind_to_library(&candidate) {
                    return Some(Pdfium::new(bindings));
                }
            }
        }
        Pdfium::bind_to_system_library()
            .ok()
            .map(Pdfium::new)
    });

    cached.as_ref().ok_or_else(|| MISSING_HINT.to_string())
}

/// 按页栅格化器：文档只打开一次，渲染完的页面交给调用方，随即释放。
///
/// 之前的实现一次把整本 PDF 渲成 `Vec<RenderedPage>`，即使只要 1~3 页也会
/// 把每页的 RGBA 位图与 PNG 全留在内存里（A4@2x 单页 RGBA 约 8MB）。
pub struct PageRenderer {
    doc: PdfDocument<'static>,
    scale: f64,
}

impl PageRenderer {
    /// `scale` 是相对 72dpi 的倍数（2.0 ≈ 144dpi），非法值按 2.0 处理。
    pub fn open(path: &Path, scale: f64) -> Result<Self, String> {
        let pdfium = instance()?;
        let scale = if scale.is_finite() && scale > 0.1 { scale } else { 2.0 };

        let doc = pdfium
            .load_pdf_from_file(path, None)
            .map_err(|e| format!("打开 PDF 失败（可能已加密）: {e}"))?;

        if doc.pages().len() == 0 {
            return Err("PDF 里没有页面".into());
        }

        Ok(Self { doc, scale })
    }

    pub fn total(&self) -> u32 {
        self.doc.pages().len().max(0) as u32
    }

    /// 渲染完的尺寸除以它就是 PDF 的点尺寸
    pub fn scale(&self) -> f64 {
        self.scale
    }

    /// 渲染第 `page_no` 页（从 1 开始）
    pub fn render(&self, page_no: u32) -> Result<RenderedPage, String> {
        let pages = self.doc.pages();
        let index = page_no.saturating_sub(1);
        if page_no == 0 || index >= self.total() {
            return Err(format!("页码超出范围: {page_no}（共 {} 页）", pages.len()));
        }

        let page = pages
            .get(index as i32)
            .map_err(|e| format!("读取第 {page_no} 页失败: {e}"))?;

        let width_px = (page.width().value as f64 * self.scale).round().max(1.0) as i32;
        let config = PdfRenderConfig::new()
            .set_target_width(width_px)
            .set_clear_color(PdfColor::WHITE);

        let bitmap = page
            .render_with_config(&config)
            .map_err(|e| format!("渲染第 {page_no} 页失败: {e}"))?;

        let width = bitmap.width() as u32;
        let height = bitmap.height() as u32;
        let rgba = bitmap.as_rgba_bytes();
        let png = encode_png(width, height, &rgba)?;

        Ok(RenderedPage {
            width,
            height,
            png,
        })
    }
}

/// 用 png crate 把 RGBA 缓冲编码成 PNG
pub fn encode_png(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder
            .write_header()
            .map_err(|e| format!("PNG 编码失败: {e}"))?;
        writer
            .write_image_data(rgba)
            .map_err(|e| format!("PNG 写入失败: {e}"))?;
    }
    Ok(out)
}