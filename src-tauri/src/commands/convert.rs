use std::path::{Path, PathBuf};
use std::process::Command;

fn libreoffice_candidates() -> Vec<PathBuf> {
    if cfg!(target_os = "macos") {
        vec![
            PathBuf::from("/Applications/LibreOffice.app/Contents/MacOS/soffice"),
            PathBuf::from("/Applications/LibreOfficeDev.app/Contents/MacOS/soffice"),
        ]
    } else if cfg!(target_os = "windows") {
        vec![
            PathBuf::from(r"C:\Program Files\LibreOffice\program\soffice.exe"),
            PathBuf::from(r"C:\Program Files (x86)\LibreOffice\program\soffice.exe"),
        ]
    } else {
        vec![PathBuf::from("/usr/bin/soffice"), PathBuf::from("/usr/local/bin/soffice")]
    }
}

fn detect_libreoffice_path() -> Option<PathBuf> {
    for p in libreoffice_candidates() {
        if p.exists() {
            return Some(p);
        }
    }
    // 回退到 PATH 里的 soffice / libreoffice
    for name in ["soffice", "libreoffice"] {
        if let Ok(out) = Command::new("which").arg(name).output() {
            if out.status.success() {
                let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !path.is_empty() {
                    return Some(PathBuf::from(path));
                }
            }
        }
    }
    None
}

/// 返回检测到的 LibreOffice 路径，未安装时返回空串
#[tauri::command]
pub fn detect_libreoffice() -> String {
    detect_libreoffice_path()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default()
}

/// Office(doc/xls/ppt) 转 PDF，返回生成的 PDF 路径
#[tauri::command]
pub fn office_to_pdf(path: String) -> Result<String, String> {
    let soffice = detect_libreoffice_path().ok_or_else(|| {
        "未检测到 LibreOffice，无法转换 Office 文件。请先安装：https://www.libreoffice.org/download/"
            .to_string()
    })?;

    let src = Path::new(&path);
    if !src.exists() {
        return Err(format!("文件不存在: {path}"));
    }

    let out_dir = std::env::temp_dir().join("devkit-office");
    std::fs::create_dir_all(&out_dir).map_err(|e| format!("创建临时目录失败: {e}"))?;

    let status = Command::new(&soffice)
        .arg("--headless")
        .arg("--norestore")
        .arg("--nolockcheck")
        .arg("--convert-to")
        .arg("pdf")
        .arg("--outdir")
        .arg(&out_dir)
        .arg(&path)
        .status()
        .map_err(|e| format!("启动 LibreOffice 失败: {e}"))?;

    if !status.success() {
        return Err("LibreOffice 转换失败".into());
    }

    let stem = src
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "output".into());
    let produced = out_dir.join(format!("{stem}.pdf"));
    if !produced.exists() {
        return Err("转换完成但未找到输出 PDF".into());
    }
    Ok(produced.to_string_lossy().to_string())
}

/// 把一段完整 HTML 转成 PDF（借助 LibreOffice），返回临时 PDF 路径
#[tauri::command]
pub fn html_to_pdf(html: String, page_size: String) -> Result<String, String> {
    let soffice = detect_libreoffice_path().ok_or_else(|| {
        "未检测到 LibreOffice，无法直接生成 PDF。可先在右侧点「导出 HTML」，再用浏览器打印成 PDF。"
            .to_string()
    })?;

    let dir = std::env::temp_dir().join("devkit-html2pdf");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建临时目录失败: {e}"))?;

    let stamp = std::process::id();
    let html_path = dir.join(format!("doc-{stamp}.html"));
    let size_css = match page_size.as_str() {
        "A5" => "A5",
        "Letter" => "Letter",
        "Legal" => "Legal",
        _ => "A4",
    };
    let wrapped = format!(
        "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><style>@page {{ size: {size_css}; margin: 18mm 16mm; }}</style></head><body>{html}</body></html>"
    );
    std::fs::write(&html_path, wrapped).map_err(|e| format!("写入临时 HTML 失败: {e}"))?;

    let status = Command::new(&soffice)
        .arg("--headless")
        .arg("--norestore")
        .arg("--nolockcheck")
        .arg("--convert-to")
        .arg("pdf")
        .arg("--outdir")
        .arg(&dir)
        .arg(&html_path)
        .status()
        .map_err(|e| format!("启动 LibreOffice 失败: {e}"))?;

    if !status.success() {
        return Err("LibreOffice 转换失败".into());
    }

    let produced = dir.join(format!("doc-{stamp}.pdf"));
    if !produced.exists() {
        return Err("转换完成但未找到输出 PDF".into());
    }
    Ok(produced.to_string_lossy().to_string())
}

/// 当前应用版本（来自 tauri.conf.json / Cargo.toml）
#[tauri::command]
pub fn app_version(app: tauri::AppHandle) -> String {
    app.package_info().version.to_string()
}