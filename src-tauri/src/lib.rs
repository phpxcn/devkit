pub mod commands;

use commands::{convert, excel, fsx, hash, pdf};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            // 文件
            fsx::read_text_file,
            fsx::write_text_file,
            fsx::read_binary_base64,
            fsx::write_binary_base64,
            fsx::path_exists,
            fsx::file_meta,
            fsx::read_dir,
            fsx::temp_path,
            fsx::copy_file,
            // 哈希
            hash::hash_text,
            hash::hash_file,
            // PDF
            pdf::pdf_info,
            pdf::pdf_merge,
            pdf::pdf_split,
            pdf::pdf_extract,
            pdf::pdf_delete_pages,
            pdf::pdf_rotate,
            pdf::pdf_decrypt,
            pdf::pdf_compress,
            // Excel
            excel::xlsx_read,
            excel::xlsx_write,
            // Office 转换
            convert::detect_libreoffice,
            convert::office_to_pdf,
            convert::html_to_pdf,
            // 应用信息
            convert::app_version,
        ])
        .run(tauri::generate_context!())
        .expect("启动 DevKit 失败");
}