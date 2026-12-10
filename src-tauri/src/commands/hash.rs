use md5::Md5;
use sha1::Sha1;
use sha2::{Digest, Sha256, Sha512};
use std::fs::File;
use std::io::{BufReader, Read};

fn hex_of<D: Digest>(mut hasher: D, mut reader: impl Read) -> Result<String, String> {
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = reader.read(&mut buf).map_err(|e| format!("读取失败: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn hash_reader(algo: &str, reader: impl Read) -> Result<String, String> {
    match algo.to_ascii_lowercase().as_str() {
        "md5" => hex_of(Md5::new(), reader),
        "sha1" => hex_of(Sha1::new(), reader),
        "sha256" => hex_of(Sha256::new(), reader),
        "sha512" => hex_of(Sha512::new(), reader),
        other => Err(format!("不支持的算法: {other}")),
    }
}

#[tauri::command]
pub fn hash_text(text: String, algo: String) -> Result<String, String> {
    hash_reader(&algo, text.as_bytes())
}

#[tauri::command]
pub fn hash_file(path: String, algo: String) -> Result<String, String> {
    let f = File::open(&path).map_err(|e| format!("打开文件失败 {path}: {e}"))?;
    hash_reader(&algo, BufReader::new(f))
}