//! 后端命令的集成测试：用真实文件跑通 Excel 读写、PDF 合并/提取与哈希。

use devkit_lib::commands::{excel, hash, pdf, pdf_convert, pdf_encrypt};
use lopdf::{dictionary, Document, Object, Stream};
use std::path::{Path, PathBuf};

fn tmp_dir() -> PathBuf {
    let dir = std::env::temp_dir().join("devkit-tests");
    std::fs::create_dir_all(&dir).expect("创建测试目录");
    dir
}

/// 用 lopdf 造一个只有文字、共 pages 页的最小 PDF
fn make_pdf(path: &Path, pages: usize) {
    let mut doc = Document::new();
    let pages_id = doc.new_object_id();
    let font_id = doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Helvetica",
    });

    let mut kids = Vec::new();
    for _ in 0..pages {
        let content = Stream::new(
            dictionary! {},
            b"BT /F1 24 Tf 100 700 Td (DevKit) Tj ET".to_vec(),
        );
        let content_id = doc.add_object(content);
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => Object::Reference(pages_id),
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
            "Contents" => Object::Reference(content_id),
            "Resources" => dictionary! {
                "Font" => dictionary! { "F1" => Object::Reference(font_id) },
            },
        });
        kids.push(Object::Reference(page_id));
    }

    doc.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Kids" => Object::Array(kids),
            "Count" => pages as i64,
        }),
    );
    let catalog_id = doc.add_object(dictionary! {
        "Type" => "Catalog",
        "Pages" => Object::Reference(pages_id),
    });
    doc.trailer.set("Root", Object::Reference(catalog_id));
    doc.compress();
    doc.save(path).expect("写入测试 PDF");
}

#[test]
fn xlsx_write_then_read_roundtrip() {
    let path = tmp_dir().join("roundtrip.xlsx");
    let path_s = path.to_string_lossy().to_string();

    let sheets = vec![excel::SheetInput {
        name: "数据".into(),
        header: true,
        rows: vec![
            vec!["名称".into(), "数量".into(), "单价".into()],
            vec!["苹果".into(), "12".into(), "3.5".into()],
            vec!["香蕉".into(), "7".into(), "2".into()],
        ],
    }];

    excel::xlsx_write(path_s.clone(), sheets).expect("写出 xlsx");

    let wb = excel::xlsx_read(path_s, None).expect("读回 xlsx");
    assert_eq!(wb.sheets.len(), 1);
    let sheet = &wb.sheets[0];
    assert_eq!(sheet.name, "数据");
    assert_eq!(sheet.rows[0], vec!["名称", "数量", "单价"]);
    assert_eq!(sheet.rows[1][0], "苹果");
    // 数字型字符串应写成数值单元格，读回仍是 12 / 3.5
    assert_eq!(sheet.rows[1][1], "12");
    assert_eq!(sheet.rows[1][2], "3.5");
    assert_eq!(sheet.row_count, 3);
}

#[test]
fn pdf_merge_and_extract() {
    let dir = tmp_dir();
    let a = dir.join("a.pdf");
    let b = dir.join("b.pdf");
    make_pdf(&a, 2);
    make_pdf(&b, 3);

    let merged = dir.join("merged.pdf");
    pdf::pdf_merge(
        vec![
            a.to_string_lossy().to_string(),
            b.to_string_lossy().to_string(),
        ],
        merged.to_string_lossy().to_string(),
    )
    .expect("合并 PDF");

    let info = pdf::pdf_info(merged.to_string_lossy().to_string()).expect("读取信息");
    assert_eq!(info.pages, 5, "2 页 + 3 页应为 5 页");

    // 提取 1-2 页
    let out = dir.join("p1-2.pdf");
    pdf::pdf_extract(
        merged.to_string_lossy().to_string(),
        "1-2".into(),
        out.to_string_lossy().to_string(),
    )
    .expect("提取页面");
    let extracted = pdf::pdf_info(out.to_string_lossy().to_string()).expect("读取提取结果");
    assert_eq!(extracted.pages, 2);
}

#[test]
fn pdf_split_and_delete() {
    let dir = tmp_dir();
    let src = dir.join("src3.pdf");
    make_pdf(&src, 3);

    let out_dir = dir.join("split");
    let parts = pdf::pdf_split(src.to_string_lossy().to_string(), out_dir.to_string_lossy().to_string())
        .expect("拆分 PDF");
    assert_eq!(parts.len(), 3, "3 页应拆成 3 个文件");
    for p in &parts {
        let info = pdf::pdf_info(p.clone()).expect("读取拆分结果");
        assert_eq!(info.pages, 1);
    }

    let removed = dir.join("removed.pdf");
    pdf::pdf_delete_pages(
        src.to_string_lossy().to_string(),
        "2".into(),
        removed.to_string_lossy().to_string(),
    )
    .expect("删除页面");
    let info = pdf::pdf_info(removed.to_string_lossy().to_string()).expect("读取删除结果");
    assert_eq!(info.pages, 2);
}

#[test]
fn hash_matches_known_vectors() {
    // "abc" 的标准测试向量
    assert_eq!(
        hash::hash_text("abc".into(), "sha256".into()).unwrap(),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    assert_eq!(
        hash::hash_text("abc".into(), "md5".into()).unwrap(),
        "900150983cd24fb0d6963f7d28e17f72"
    );

    // 文件哈希与文本哈希结果一致
    let path = tmp_dir().join("abc.txt");
    std::fs::write(&path, b"abc").unwrap();
    assert_eq!(
        hash::hash_file(path.to_string_lossy().to_string(), "sha256".into()).unwrap(),
        hash::hash_text("abc".into(), "sha256".into()).unwrap()
    );
}
#[test]
fn pdf_to_images_renders_png() {
    let dir = tmp_dir();
    let src = dir.join("img-src.pdf");
    make_pdf(&src, 2);
    let out_dir = dir.join("png");
    let files = pdf_convert::pdf_to_images(
        src.to_string_lossy().to_string(),
        out_dir.to_string_lossy().to_string(),
        None,
        Some(1.5),
    )
    .expect("渲染 PDF");
    assert_eq!(files.len(), 2, "2 页应导出 2 张图");
    for f in &files {
        let bytes = std::fs::read(f).expect("读取 PNG");
        assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n", "应为合法 PNG");
        assert!(bytes.len() > 1000, "图片不应是空白占位");
    }
}

#[test]
fn pdf_to_docx_and_pptx_and_xlsx() {
    use std::io::Read;
    let dir = tmp_dir();
    let src = dir.join("conv-src.pdf");
    make_pdf(&src, 2);
    let src_s = src.to_string_lossy().to_string();

    let docx = dir.join("out.docx");
    let pages = pdf_convert::pdf_to_docx(
        src_s.clone(),
        docx.to_string_lossy().to_string(),
        None,
    )
    .expect("转 Word");
    assert_eq!(pages, 2);
    let bytes = std::fs::read(&docx).expect("读取 docx");
    assert_eq!(&bytes[..2], b"PK", "docx 应是 zip 容器");
    let text = String::from_utf8_lossy(&bytes);
    assert!(text.contains("word/document.xml"));
    assert!(text.contains("DevKit"), "正文应包含原文");

    let pptx = dir.join("out.pptx");
    let slides =
        pdf_convert::pdf_to_pptx(src_s.clone(), pptx.to_string_lossy().to_string(), None, None)
            .expect("转 PPT");
    assert_eq!(slides, 2);
    let bytes = std::fs::read(&pptx).expect("读取 pptx");
    assert_eq!(&bytes[..2], b"PK");
    let text = String::from_utf8_lossy(&bytes);
    for name in [
        "ppt/presentation.xml",
        "ppt/slides/slide1.xml",
        "ppt/slides/slide2.xml",
        "ppt/media/image1.png",
        "ppt/slideMasters/slideMaster1.xml",
        "ppt/theme/theme1.xml",
    ] {
        assert!(text.contains(name), "pptx 缺少 {name}");
    }

    let xlsx = dir.join("out.xlsx");
    let sheets =
        pdf_convert::pdf_to_xlsx(src_s, xlsx.to_string_lossy().to_string(), None).expect("转 Excel");
    assert_eq!(sheets, 2);
    let wb = excel::xlsx_read(xlsx.to_string_lossy().to_string(), None).expect("读回表格");
    assert_eq!(wb.sheets.len(), 2);
    let flat: String = wb.sheets[0]
        .rows
        .iter()
        .flatten()
        .cloned()
        .collect::<Vec<_>>()
        .join(" ");
    assert!(flat.contains("DevKit"), "表格内容应包含原文，实际: {flat}");

    let _ = Read::read(&mut std::io::empty(), &mut []);
}

#[test]
fn pdf_encrypt_then_decrypt() {
    let dir = tmp_dir();
    let src = dir.join("enc-src.pdf");
    make_pdf(&src, 1);
    let enc = dir.join("enc.pdf");

    pdf_encrypt::pdf_encrypt(
        src.to_string_lossy().to_string(),
        "open123".into(),
        String::new(),
        enc.to_string_lossy().to_string(),
    )
    .expect("加密 PDF");

    let loaded = Document::load(&enc).expect("加载加密 PDF");
    assert!(loaded.is_encrypted(), "输出应为加密文档");

    let mut doc = Document::load(&enc).unwrap();
    doc.decrypt("open123").expect("用正确密码解密");
    let text = doc.extract_text(&[1]).unwrap_or_default();
    assert!(text.contains("DevKit"), "解密后应能读到原文，实际: {text}");

    let mut wrong = Document::load(&enc).unwrap();
    assert!(wrong.decrypt("bad-password").is_err(), "错误密码应失败");
}
