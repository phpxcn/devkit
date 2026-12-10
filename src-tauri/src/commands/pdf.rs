use lopdf::{dictionary, Document, Object, ObjectId};
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Serialize)]
pub struct PdfInfo {
    pub pages: usize,
    pub version: String,
    pub encrypted: bool,
    pub size: u64,
}

fn err<E: std::fmt::Display>(ctx: &str, e: E) -> String {
    format!("{ctx}: {e}")
}

/// 解析 "all" / "1-3,5,8-10" 形式的页码表达式，返回升序去重的 1 基页码
pub(crate) fn parse_pages(spec: &str, total: u32) -> Result<Vec<u32>, String> {
    let s = spec.trim();
    if s.is_empty() || s.eq_ignore_ascii_case("all") {
        return Ok((1..=total).collect());
    }
    let mut out = Vec::new();
    for part in s.split(',') {
        let part = part.trim();
        if part.is_empty() {
            continue;
        }
        match part.split_once('-') {
            Some((a, b)) => {
                let a: u32 = a.trim().parse().map_err(|_| format!("无效页码范围: {part}"))?;
                let b: u32 = b.trim().parse().map_err(|_| format!("无效页码范围: {part}"))?;
                if a == 0 || b < a {
                    return Err(format!("无效页码范围: {part}"));
                }
                for p in a..=b.min(total) {
                    out.push(p);
                }
            }
            None => {
                let p: u32 = part.parse().map_err(|_| format!("无效页码: {part}"))?;
                if p >= 1 && p <= total {
                    out.push(p);
                }
            }
        }
    }
    out.sort_unstable();
    out.dedup();
    if out.is_empty() {
        return Err(format!("没有匹配的页码: {spec}"));
    }
    Ok(out)
}

#[tauri::command]
pub fn pdf_info(path: String) -> Result<PdfInfo, String> {
    let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    let doc = Document::load(&path).map_err(|e| err("解析 PDF 失败", e))?;
    Ok(PdfInfo {
        pages: doc.get_pages().len(),
        version: doc.version.clone(),
        encrypted: doc.is_encrypted(),
        size,
    })
}

/// 合并多个 PDF，按传入顺序拼接
#[tauri::command]
pub fn pdf_merge(paths: Vec<String>, out: String) -> Result<String, String> {
    if paths.len() < 2 {
        return Err("至少需要 2 个 PDF 文件".into());
    }

    let mut merged = Document::new();
    merged.version = "1.5".to_string();
    let pages_id = merged.new_object_id();
    let mut kids: Vec<Object> = Vec::new();
    let mut page_ids: Vec<ObjectId> = Vec::new();
    let mut max_id: u32 = 1;

    for p in &paths {
        let mut doc = Document::load(p).map_err(|e| err(&format!("载入失败 {p}"), e))?;
        // 重编号，避免不同文档的对象 id 冲突
        doc.renumber_objects_with(max_id);
        max_id = doc.max_id + 1;

        for (_, id) in doc.get_pages() {
            page_ids.push(id);
        }
        for (id, obj) in doc.objects {
            merged.objects.insert(id, obj);
        }
    }

    // 统一把页面的父节点指向新的 Pages 树
    for id in &page_ids {
        if let Ok(Object::Dictionary(d)) = merged.get_object_mut(*id) {
            d.set("Parent", Object::Reference(pages_id));
        }
        kids.push(Object::Reference(*id));
    }
    merged.max_id = max_id;

    let count = kids.len() as i64;
    merged.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Kids" => Object::Array(kids),
            "Count" => Object::Integer(count),
        }),
    );
    let catalog_id = merged.add_object(dictionary! {
        "Type" => "Catalog",
        "Pages" => Object::Reference(pages_id),
    });
    merged.trailer.set("Root", Object::Reference(catalog_id));

    merged.compress();
    merged
        .save(&out)
        .map_err(|e| err(&format!("保存失败 {out}"), e))?;
    Ok(out)
}

/// 提取指定页，输出为一个新 PDF
#[tauri::command]
pub fn pdf_extract(path: String, ranges: String, out: String) -> Result<String, String> {
    let mut doc = Document::load(&path).map_err(|e| err("解析 PDF 失败", e))?;
    let total = doc.get_pages().len() as u32;
    let keep = parse_pages(&ranges, total)?;
    let remove: Vec<u32> = (1..=total).filter(|p| !keep.contains(p)).collect();
    if !remove.is_empty() {
        doc.delete_pages(&remove);
    }
    doc.prune_objects();
    doc.compress();
    doc.save(&out)
        .map_err(|e| err(&format!("保存失败 {out}"), e))?;
    Ok(out)
}

/// 删除指定页，输出为新文件（不覆盖源文件）
#[tauri::command]
pub fn pdf_delete_pages(path: String, ranges: String, out: String) -> Result<String, String> {
    let mut doc = Document::load(&path).map_err(|e| err("解析 PDF 失败", e))?;
    let total = doc.get_pages().len() as u32;
    let remove = parse_pages(&ranges, total)?;
    if remove.len() as u32 >= total {
        return Err("不能删除全部页面".into());
    }
    doc.delete_pages(&remove);
    doc.prune_objects();
    doc.compress();
    doc.save(&out)
        .map_err(|e| err(&format!("保存失败 {out}"), e))?;
    Ok(out)
}

/// 每页拆成独立文件；返回生成的文件列表
#[tauri::command]
pub fn pdf_split(path: String, out_dir: String) -> Result<Vec<String>, String> {
    let probe = Document::load(&path).map_err(|e| err("解析 PDF 失败", e))?;
    let total = probe.get_pages().len() as u32;
    drop(probe);

    let dir = Path::new(&out_dir);
    std::fs::create_dir_all(dir).map_err(|e| err("创建输出目录失败", e))?;
    let stem = Path::new(&path)
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "page".into());

    let mut outs = Vec::new();
    for page in 1..=total {
        let mut doc = Document::load(&path).map_err(|e| err("解析 PDF 失败", e))?;
        let remove: Vec<u32> = (1..=total).filter(|p| *p != page).collect();
        if !remove.is_empty() {
            doc.delete_pages(&remove);
        }
        doc.prune_objects();
        doc.compress();
        let target = dir.join(format!("{stem}-{:03}.pdf", page));
        doc.save(&target)
            .map_err(|e| err(&format!("保存失败 {}", target.display()), e))?;
        outs.push(target.to_string_lossy().to_string());
    }
    Ok(outs)
}

/// 旋转指定页（顺时针角度，90/180/270）
#[tauri::command]
pub fn pdf_rotate(
    path: String,
    ranges: String,
    degrees: i64,
    out: String,
) -> Result<String, String> {
    if ![90, 180, 270].contains(&degrees) {
        return Err("旋转角度只能是 90 / 180 / 270".into());
    }
    let mut doc = Document::load(&path).map_err(|e| err("解析 PDF 失败", e))?;
    let pages: BTreeMap<u32, ObjectId> = doc.get_pages();
    let target = parse_pages(&ranges, pages.len() as u32)?;

    for p in target {
        if let Some(id) = pages.get(&p).copied() {
            if let Ok(Object::Dictionary(d)) = doc.get_object_mut(id) {
                let current = d
                    .get(b"Rotate".as_slice())
                    .ok()
                    .and_then(|o| o.as_i64().ok())
                    .unwrap_or(0);
                d.set("Rotate", Object::Integer((current + degrees).rem_euclid(360)));
            }
        }
    }
    doc.save(&out)
        .map_err(|e| err(&format!("保存失败 {out}"), e))?;
    Ok(out)
}

/// 用密码解密 PDF
#[tauri::command]
pub fn pdf_decrypt(path: String, password: String, out: String) -> Result<String, String> {
    let mut doc = Document::load(&path).map_err(|e| err("解析 PDF 失败", e))?;
    if doc.is_encrypted() {
        doc.decrypt(&password)
            .map_err(|e| err("解密失败（密码可能不正确）", e))?;
    }
    doc.compress();
    doc.save(&out)
        .map_err(|e| err(&format!("保存失败 {out}"), e))?;
    Ok(out)
}

/// 重写压缩：压缩流 + 清理无用对象 + 现代交叉引用表
#[tauri::command]
pub fn pdf_compress(path: String, out: String) -> Result<String, String> {
    let mut doc = Document::load(&path).map_err(|e| err("解析 PDF 失败", e))?;
    doc.prune_objects();
    doc.compress();
    doc.save(&out)
        .map_err(|e| err(&format!("保存失败 {out}"), e))?;
    Ok(out)
}

/// 在系统临时目录准备输出路径
#[allow(dead_code)]
pub fn default_out(dir: &str, stem: &str, suffix: &str) -> PathBuf {
    Path::new(dir).join(format!("{stem}-{suffix}.pdf"))
}