use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};

#[derive(Serialize)]
pub struct FileMeta {
    pub name: String,
    pub path: String,
    pub size: u64,
    pub is_dir: bool,
    pub ext: String,
}

#[derive(Serialize)]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
}

fn io_err<E: std::fmt::Display>(e: E) -> String {
    format!("IO 错误: {e}")
}

/// 读取文本文件（UTF-8，自动去 BOM）
#[tauri::command]
pub fn read_text_file(path: String) -> Result<String, String> {
    let bytes = fs::read(&path).map_err(|e| format!("读取失败 {path}: {e}"))?;
    let text = String::from_utf8(bytes).map_err(|_| format!("文件不是有效的 UTF-8: {path}"))?;
    Ok(text.trim_start_matches('\u{feff}').to_string())
}

/// 复制文件（用于把临时目录里的产物落到用户选定位置）
#[tauri::command]
pub fn copy_file(src: String, dst: String) -> Result<u64, String> {
    let size = fs::copy(&src, &dst)
        .map_err(|e| format!("复制失败 {src} → {dst}: {e}"))?;
    Ok(size)
}

/// 写入文本文件（UTF-8）
#[tauri::command]
pub fn write_text_file(path: String, contents: String) -> Result<(), String> {
    if let Some(parent) = Path::new(&path).parent() {
        fs::create_dir_all(parent).map_err(io_err)?;
    }
    fs::write(&path, contents.as_bytes()).map_err(|e| format!("写入失败 {path}: {e}"))
}

/// 读取二进制文件并转 base64（仅用于预览等小文件；大文件请让 Rust 侧直接处理路径）
#[tauri::command]
pub fn read_binary_base64(path: String) -> Result<String, String> {
    let bytes = fs::read(&path).map_err(|e| format!("读取失败 {path}: {e}"))?;
    Ok(B64.encode(bytes))
}

/// 把 base64 内容写入文件
#[tauri::command]
pub fn write_binary_base64(path: String, base64: String) -> Result<(), String> {
    let bytes = B64
        .decode(base64.as_bytes())
        .map_err(|e| format!("base64 解码失败: {e}"))?;
    if let Some(parent) = Path::new(&path).parent() {
        fs::create_dir_all(parent).map_err(io_err)?;
    }
    fs::write(&path, bytes).map_err(|e| format!("写入失败 {path}: {e}"))
}

#[tauri::command]
pub fn path_exists(path: String) -> bool {
    Path::new(&path).exists()
}

#[tauri::command]
pub fn file_meta(path: String) -> Result<FileMeta, String> {
    let p = Path::new(&path);
    let md = fs::metadata(p).map_err(|e| format!("无法读取文件信息 {path}: {e}"))?;
    Ok(FileMeta {
        name: p
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default(),
        path: path.clone(),
        size: md.len(),
        is_dir: md.is_dir(),
        ext: super::norm_ext(&path),
    })
}

#[tauri::command]
pub fn read_dir(path: String) -> Result<Vec<DirEntry>, String> {
    let mut out = Vec::new();
    let rd = fs::read_dir(&path).map_err(|e| format!("读取目录失败 {path}: {e}"))?;
    for entry in rd.flatten() {
        let p = entry.path();
        let md = entry.metadata().ok();
        out.push(DirEntry {
            name: p
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default(),
            path: p.to_string_lossy().to_string(),
            is_dir: md.as_ref().map(|m| m.is_dir()).unwrap_or(false),
            size: md.map(|m| m.len()).unwrap_or(0),
        });
    }
    out.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then(a.name.cmp(&b.name)));
    Ok(out)
}

/// 在系统临时目录下生成一个唯一路径（含扩展名），用于中间产物
#[tauri::command]
pub fn temp_path(ext: String) -> Result<String, String> {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join("devkit");
    fs::create_dir_all(&dir).map_err(io_err)?;
    let name = format!("devkit-{}-{}.{}", std::process::id(), stamp, ext);
    let p: PathBuf = dir.join(name);
    Ok(p.to_string_lossy().to_string())
}