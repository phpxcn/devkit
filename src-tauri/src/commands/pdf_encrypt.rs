//! PDF 加密：自己实现 Standard Security Handler（V=2 / R=3 / RC4-128）。
//!
//! lopdf 只公开了解密侧的 `Document::encrypt` 参数构造，无法从零生成加密字典，
//! 所以这里按 ISO 32000-1 的算法 2/3/5 计算 /O /U /密钥，再逐个对象加密后写盘。

use lopdf::{Dictionary, Document, Object, StringFormat};
use md5::{Digest, Md5};
use std::path::Path;

const PAD: [u8; 32] = [
    0x28, 0xBF, 0x4E, 0x5E, 0x4E, 0x75, 0x8A, 0x41, 0x64, 0x00, 0x4E, 0x56, 0xFF, 0xFA, 0x01, 0x08,
    0x2E, 0x2E, 0x00, 0xB6, 0xD0, 0x68, 0x3E, 0x80, 0x2F, 0x0C, 0xA9, 0xFE, 0x64, 0x53, 0x69, 0x7A,
];

struct Rc4 {
    s: [u8; 256],
    i: usize,
    j: usize,
}

impl Rc4 {
    fn new(key: &[u8]) -> Self {
        let mut s = [0u8; 256];
        for (idx, slot) in s.iter_mut().enumerate() {
            *slot = idx as u8;
        }
        let mut j = 0usize;
        for i in 0..256 {
            j = (j + s[i] as usize + key[i % key.len()] as usize) & 0xff;
            s.swap(i, j);
        }
        Self { s, i: 0, j: 0 }
    }

    fn apply(&mut self, data: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(data.len());
        for &byte in data {
            self.i = (self.i + 1) & 0xff;
            self.j = (self.j + self.s[self.i] as usize) & 0xff;
            self.s.swap(self.i, self.j);
            let k = self.s[(self.s[self.i] as usize + self.s[self.j] as usize) & 0xff];
            out.push(byte ^ k);
        }
        out
    }
}

fn pad_password(password: &[u8]) -> [u8; 32] {
    let mut out = [0u8; 32];
    let take = password.len().min(32);
    out[..take].copy_from_slice(&password[..take]);
    if take < 32 {
        out[take..].copy_from_slice(&PAD[..32 - take]);
    }
    out
}

fn md5_bytes(data: &[u8]) -> Vec<u8> {
    Md5::digest(data).to_vec()
}

/// 算法 3：由用户/所有者口令算出 /O
fn compute_owner_value(user: &[u8], owner: &[u8]) -> [u8; 32] {
    let mut hash = md5_bytes(&pad_password(owner));
    for _ in 0..50 {
        hash = md5_bytes(&hash);
    }
    let key = &hash[..16];

    let mut data = Rc4::new(key).apply(&pad_password(user));
    for i in 1..=19u8 {
        let round_key: Vec<u8> = key.iter().map(|b| b ^ i).collect();
        data = Rc4::new(&round_key).apply(&data);
    }

    let mut out = [0u8; 32];
    out.copy_from_slice(&data[..32]);
    out
}

/// 算法 2：文件加密密钥
fn compute_file_key(user: &[u8], owner: &[u8; 32], permissions: i32, id0: &[u8]) -> [u8; 16] {
    let mut hasher = Md5::new();
    hasher.update(pad_password(user));
    hasher.update(owner);
    hasher.update(permissions.to_le_bytes());
    hasher.update(id0);
    let mut hash = hasher.finalize().to_vec();
    for _ in 0..50 {
        hash = md5_bytes(&hash);
    }
    let mut key = [0u8; 16];
    key.copy_from_slice(&hash[..16]);
    key
}

/// 算法 5：/U 值（前 16 字节有效，后 16 字节是填充）
fn compute_user_value(file_key: &[u8; 16], id0: &[u8]) -> [u8; 32] {
    let mut hasher = Md5::new();
    hasher.update(PAD);
    hasher.update(id0);
    let mut data = Rc4::new(file_key).apply(&hasher.finalize());
    for i in 1..=19u8 {
        let round_key: Vec<u8> = file_key.iter().map(|b| b ^ i).collect();
        data = Rc4::new(&round_key).apply(&data);
    }
    let mut out = [0u8; 32];
    out[..16].copy_from_slice(&data[..16]);
    out[16..].copy_from_slice(&PAD[..16]);
    out
}

/// 每个对象的密钥：MD5(文件密钥 ‖ 对象号3字节 ‖ 代号2字节) 取前 16 字节
fn object_key(file_key: &[u8; 16], num: u32, gen: u16) -> [u8; 16] {
    let num_bytes = num.to_le_bytes();
    let gen_bytes = gen.to_le_bytes();
    let mut hasher = Md5::new();
    hasher.update(file_key);
    hasher.update(&num_bytes[..3]);
    hasher.update(&gen_bytes[..2]);
    let digest = hasher.finalize();
    let mut key = [0u8; 16];
    key.copy_from_slice(&digest[..16]);
    key
}

fn is_xref_stream(obj: &Object) -> bool {
    obj.as_stream()
        .map(|s| s.dict.has_type(b"XRef"))
        .unwrap_or(false)
}

fn encrypt_object(obj: &mut Object, key: &[u8; 16]) {
    match obj {
        Object::String(bytes, format) => {
            // 已经加密过的（十六进制）不再重复处理
            if matches!(format, StringFormat::Hexadecimal) {
                return;
            }
            *bytes = Rc4::new(key).apply(bytes);
            *format = StringFormat::Hexadecimal;
        }
        Object::Array(items) => {
            for item in items.iter_mut() {
                encrypt_object(item, key);
            }
        }
        Object::Dictionary(dict) => {
            for (_, value) in dict.iter_mut() {
                encrypt_object(value, key);
            }
        }
        Object::Stream(stream) => {
            for (_, value) in stream.dict.iter_mut() {
                encrypt_object(value, key);
            }
            let plain = stream.content.clone();
            stream.content = Rc4::new(key).apply(&plain);
        }
        _ => {}
    }
}

fn random_id() -> Vec<u8> {
    // 注意：/dev/urandom 是无穷流，只能按需读 16 字节，绝不能整个 read 进来
    if let Ok(mut file) = std::fs::File::open("/dev/urandom") {
        let mut buf = [0u8; 16];
        if std::io::Read::read_exact(&mut file, &mut buf).is_ok() {
            return buf.to_vec();
        }
    }
    let nano = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut seed = format!("{}-{}-{:?}", nano, std::process::id(), std::thread::current().id());
    let mut out = md5_bytes(seed.as_bytes());
    seed.clear();
    out.truncate(16);
    out
}

/// 给 PDF 加上打开密码（RC4-128）。`owner_password` 留空时与打开密码相同。
#[tauri::command]
pub fn pdf_encrypt(
    path: String,
    user_password: String,
    owner_password: String,
    out: String,
) -> Result<(), String> {
    if user_password.trim().is_empty() {
        return Err("请设置打开密码".into());
    }
    if user_password.len() > 32 {
        return Err("密码最多 32 个字符（RC4-128 的限制）".into());
    }

    let mut doc = Document::load(&path).map_err(|e| format!("解析 PDF 失败: {e}"))?;
    if doc.is_encrypted() {
        return Err("这个 PDF 已经有密码保护，请先解密再重新加密".into());
    }

    let user = user_password.as_bytes();
    let owner_raw = if owner_password.trim().is_empty() {
        user_password.clone()
    } else {
        owner_password
    };
    if owner_raw.len() > 32 {
        return Err("所有者密码最多 32 个字符".into());
    }
    let owner = owner_raw.as_bytes();

    // P = -4（0xFFFFFFFC）：按规范把 bit1-2 置 0、其余全 1，等于「全部权限允许」，
    // 但仍然需要密码才能打开。低位必须按规范取 0，否则读端重算密钥会对不上。
    let permissions: i32 = -4;
    let id0 = random_id();

    let owner_value = compute_owner_value(user, owner);
    let file_key = compute_file_key(user, &owner_value, permissions, &id0);
    let user_value = compute_user_value(&file_key, &id0);

    let ids: Vec<(u32, u16)> = doc.objects.keys().copied().collect();
    for (num, gen) in ids {
        let key = object_key(&file_key, num, gen);
        if let Some(obj) = doc.objects.get_mut(&(num, gen)) {
            if is_xref_stream(obj) {
                continue;
            }
            encrypt_object(obj, &key);
        }
    }

    let mut encrypt_dict = Dictionary::new();
    encrypt_dict.set("Filter", Object::Name(b"Standard".to_vec()));
    encrypt_dict.set("V", Object::Integer(2));
    encrypt_dict.set("R", Object::Integer(3));
    encrypt_dict.set("Length", Object::Integer(128));
    encrypt_dict.set("P", Object::Integer(permissions as i64));
    encrypt_dict.set(
        "O",
        Object::String(owner_value.to_vec(), StringFormat::Hexadecimal),
    );
    encrypt_dict.set(
        "U",
        Object::String(user_value.to_vec(), StringFormat::Hexadecimal),
    );

    let encrypt_id = doc.add_object(encrypt_dict);
    doc.trailer.set("Encrypt", Object::Reference(encrypt_id));
    doc.trailer.set(
        "ID",
        Object::Array(vec![
            Object::String(id0.clone(), StringFormat::Hexadecimal),
            Object::String(id0, StringFormat::Hexadecimal),
        ]),
    );

    if let Some(parent) = Path::new(&out).parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建输出目录失败: {e}"))?;
        }
    }
    doc.save(&out).map_err(|e| format!("保存加密 PDF 失败: {e}"))?;
    Ok(())
}