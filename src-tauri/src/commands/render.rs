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

/// 把 PDF 每页渲染成 PNG。`scale` 是相对 72dpi 的倍数（2.0 ≈ 144dpi）。
pub fn render_pages(path: &Path, scale: f64) -> Result<Vec<RenderedPage>, String> {
    let pdfium = instance()?;
    let scale = if scale.is_finite() && scale > 0.1 { scale } else { 2.0 };

    let doc = pdfium
        .load_pdf_from_file(path, None)
        .map_err(|e| format!("打开 PDF 失败（可能已加密）: {e}"))?;

    let pages = doc.pages();
    let total = pages.len();
    if total == 0 {
        return Err("PDF 里没有页面".into());
    }

    let mut out = Vec::with_capacity(total as usize);
    for index in 0..total {
        let page = pages
            .get(index)
            .map_err(|e| format!("读取第 {} 页失败: {e}", index + 1))?;

        let width_px = (page.width().value as f64 * scale).round().max(1.0) as i32;
        let config = PdfRenderConfig::new()
            .set_target_width(width_px)
            .set_clear_color(PdfColor::WHITE);

        let bitmap = page
            .render_with_config(&config)
            .map_err(|e| format!("渲染第 {} 页失败: {e}", index + 1))?;

        let width = bitmap.width() as u32;
        let height = bitmap.height() as u32;
        let rgba = bitmap.as_rgba_bytes();
        let png = encode_png(width, height, &rgba)?;

        out.push(RenderedPage {
            width,
            height,
            png,
        });
    }

    Ok(out)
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