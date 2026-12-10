use calamine::{open_workbook_auto, Data, Reader};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Serialize)]
pub struct SheetData {
    pub name: String,
    pub rows: Vec<Vec<String>>,
    pub row_count: usize,
    pub col_count: usize,
}

#[derive(Serialize)]
pub struct WorkbookData {
    pub sheets: Vec<SheetData>,
    pub active: usize,
}

#[derive(Deserialize)]
pub struct SheetInput {
    pub name: String,
    pub rows: Vec<Vec<String>>,
    /// 首行是否作为表头加粗（默认 true）
    #[serde(default)]
    pub header: bool,
}

fn cell_to_string(cell: &Data) -> String {
    match cell {
        Data::Empty => String::new(),
        Data::String(s) => s.clone(),
        Data::Float(f) => {
            // 整数不显示小数点
            if f.fract() == 0.0 && f.abs() < 1e15 {
                format!("{}", *f as i64)
            } else {
                f.to_string()
            }
        }
        Data::Int(i) => i.to_string(),
        Data::Bool(b) => b.to_string(),
        Data::DateTime(dt) => dt.to_string(),
        Data::DateTimeIso(s) => s.clone(),
        Data::DurationIso(s) => s.clone(),
        Data::Error(e) => format!("{e:?}"),
    }
}

/// 读取工作簿全部工作表（或无 sheet 参数时读取第一个）
#[tauri::command]
pub fn xlsx_read(path: String, sheet: Option<String>) -> Result<WorkbookData, String> {
    let mut wb = open_workbook_auto(&path).map_err(|e| format!("打开表格失败 {path}: {e}"))?;
    let names: Vec<String> = wb.sheet_names().to_owned();
    if names.is_empty() {
        return Err("工作簿中没有工作表".into());
    }

    let wanted: Vec<String> = match &sheet {
        Some(s) => {
            if !names.contains(s) {
                return Err(format!("工作表不存在: {s}"));
            }
            vec![s.clone()]
        }
        None => names.clone(),
    };

    let mut sheets = Vec::new();
    let mut active = 0usize;
    for (idx, name) in wanted.iter().enumerate() {
        let range = wb
            .worksheet_range(name)
            .map_err(|e| format!("读取工作表 {name} 失败: {e}"))?;
        let (h, w) = range.get_size();
        let mut rows: Vec<Vec<String>> = Vec::with_capacity(h);
        for row in range.rows() {
            rows.push(row.iter().map(cell_to_string).collect());
        }
        if name == wanted.first().unwrap_or(name) {
            active = idx;
        }
        sheets.push(SheetData {
            name: name.clone(),
            row_count: h,
            col_count: w,
            rows,
        });
    }

    Ok(WorkbookData { sheets, active })
}

/// 写出 xlsx；数字型字符串会写成数值单元格，便于后续计算
#[tauri::command]
pub fn xlsx_write(path: String, sheets: Vec<SheetInput>) -> Result<String, String> {
    use rust_xlsxwriter::{Format, Workbook};

    if sheets.is_empty() {
        return Err("没有可写出的工作表".into());
    }

    let mut wb = Workbook::new();
    let header_fmt = Format::new().set_bold();
    let sheet_count = sheets.len();

    for (idx, s) in sheets.iter().enumerate() {
        let ws = wb.add_worksheet();
        let name = if s.name.trim().is_empty() {
            format!("Sheet{}", idx + 1)
        } else {
            s.name.clone()
        };
        // Excel 工作表名限制：31 字符、不能含 : \ / ? * [ ]
        let safe: String = name
            .chars()
            .map(|c| if r#":\/?*[]"#.contains(c) { '_' } else { c })
            .take(31)
            .collect();
        if !safe.is_empty() {
            let _ = ws.set_name(&safe);
        }

        for (r, row) in s.rows.iter().enumerate() {
            let is_header = s.header && r == 0;
            for (c, val) in row.iter().enumerate() {
                if val.is_empty() {
                    continue;
                }
                let row_i = r as u32;
                let col_i = c as u16;
                if is_header {
                    let _ = ws.write_string_with_format(row_i, col_i, val, &header_fmt);
                    continue;
                }
                match val.parse::<f64>() {
                    Ok(n) if !val.trim().is_empty() && val.trim().len() < 18 => {
                        let _ = ws.write_number(row_i, col_i, n);
                    }
                    _ => {
                        let _ = ws.write_string(row_i, col_i, val);
                    }
                }
            }
        }
    }

    if let Some(parent) = Path::new(&path).parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("创建输出目录失败: {e}"))?;
    }
    wb.save(&path)
        .map_err(|e| format!("保存表格失败 {path}: {e}"))?;
    Ok(format!("已写出 {sheet_count} 个工作表 -> {path}"))
}