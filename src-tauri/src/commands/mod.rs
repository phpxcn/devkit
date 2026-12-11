pub mod app;
pub mod convert;
pub mod md_pdf;
pub mod excel;
pub mod fsx;
pub mod hash;
pub mod ooxml;
pub mod pdf;
pub mod pdf_convert;
pub mod pdf_encrypt;
pub mod render;

/// 把大写扩展名统一成小写并去掉点
pub fn norm_ext(name: &str) -> String {
    name.rsplit('.')
        .next()
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default()
}