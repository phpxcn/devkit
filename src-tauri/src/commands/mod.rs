pub mod convert;
pub mod excel;
pub mod fsx;
pub mod hash;
pub mod pdf;

/// 把大写扩展名统一成小写并去掉点
pub fn norm_ext(name: &str) -> String {
    name.rsplit('.')
        .next()
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default()
}