//! 打开外部链接、在文件管理器中定位文件。
//!
//! 不走 tauri-plugin-opener：它的 `open-url` 命令受 ACL scope 约束，
//! 只授命令不授 scope 时会静默失败，排查成本高。这里直接调系统命令，
//! 行为在各平台可预期，也不额外占体积。

use std::path::Path;
use std::process::{Command, Stdio};

/// 只放行常见的对外链接协议，避免把任意字符串交给 shell
fn check_url(url: &str) -> Result<&str, String> {
    let u = url.trim();
    if u.is_empty() {
        return Err("链接为空".into());
    }
    let ok = ["http://", "https://", "mailto:"]
        .iter()
        .any(|p| u.starts_with(p));
    if ok {
        Ok(u)
    } else {
        Err(format!("不支持的链接协议：{u}"))
    }
}

fn spawn(mut cmd: Command) -> Result<(), String> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("启动系统程序失败：{e}"))
}

#[cfg(target_os = "macos")]
fn do_open(url: &str) -> Result<(), String> {
    let mut c = Command::new("open");
    c.arg(url);
    spawn(c)
}

#[cfg(target_os = "windows")]
fn do_open(url: &str) -> Result<(), String> {
    // start 的第一个参数是窗口标题，留空占位，避免带引号的 URL 被当成标题
    let mut c = Command::new("cmd");
    c.args(["/C", "start", "", url]);
    spawn(c)
}

#[cfg(all(unix, not(target_os = "macos")))]
fn do_open(url: &str) -> Result<(), String> {
    let mut c = Command::new("xdg-open");
    c.arg(url);
    spawn(c)
}

/// 用默认浏览器打开 http/https/mailto 链接
#[tauri::command]
pub fn open_external(url: String) -> Result<(), String> {
    do_open(check_url(&url)?)
}

#[cfg(target_os = "macos")]
fn do_reveal(path: &str) -> Result<(), String> {
    let mut c = Command::new("open");
    c.args(["-R", path]);
    spawn(c)
}

#[cfg(target_os = "windows")]
fn do_reveal(path: &str) -> Result<(), String> {
    // explorer 的 /select 只认反斜杠路径
    let p = path.replace('/', "\\");
    let mut c = Command::new("explorer");
    c.arg(format!("/select,{p}"));
    spawn(c)
}

#[cfg(all(unix, not(target_os = "macos")))]
fn do_reveal(path: &str) -> Result<(), String> {
    let dir = Path::new(path)
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string());
    let mut c = Command::new("xdg-open");
    c.arg(dir);
    spawn(c)
}

/// 在系统文件管理器中显示并选中该文件
#[tauri::command]
pub fn reveal_path(path: String) -> Result<(), String> {
    let p = Path::new(&path);
    if !p.exists() {
        return Err(format!("文件不存在：{path}"));
    }
    do_reveal(&path)
}

#[cfg(test)]
mod tests {
    use super::check_url;

    #[test]
    fn accepts_http_and_mailto() {
        assert!(check_url("https://github.com/phpxcn/devkit/releases").is_ok());
        assert!(check_url("http://example.com").is_ok());
        assert!(check_url(" mailto:a@b.com ").is_ok());
    }

    #[test]
    fn rejects_other_schemes() {
        assert!(check_url("file:///etc/passwd").is_err());
        assert!(check_url("javascript:alert(1)").is_err());
        assert!(check_url("").is_err());
    }
}