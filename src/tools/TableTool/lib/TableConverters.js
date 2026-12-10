import Papa from 'papaparse';
import TableDataset from './TableDataset.js';

/* 
  CSV 转换器 (基于 PapaParse)
*/
class CSVConverter {
    // 导出数据
    static export(dataset, options = {}) {
        const {
            delimiter = ',',
            rowDelimiter = '\n',
            quoteAll = false,
            useBom = true,
            prefix = '',
            suffix = ''
        } = options;

        const escapeCell = (val) => {
            let str = String(val === null || val === undefined ? '' : val);
            const needsQuote = quoteAll || str.includes(delimiter) || str.includes(rowDelimiter) || str.includes('"');
            if (needsQuote) {
                str = '"' + str.replace(/"/g, '""') + '"';
            }
            return str;
        };

        let result = useBom ? '\uFEFF' : '';
        
        // 处理表头
        if (dataset.headers && dataset.headers.length > 0) {
            result += prefix + dataset.headers.map(escapeCell).join(delimiter) + suffix + rowDelimiter;
        }
        
        // 处理数据行
        dataset.rows.forEach((row, index) => {
            result += prefix + row.map(escapeCell).join(delimiter) + suffix;
            if (index < dataset.rows.length - 1) result += rowDelimiter;
        });

        return result;
    }

    // 导入数据
    static async import(csvText) {
        // 使用 PapaParse 解析导入依然是高效的
        return new Promise((resolve, reject) => {
            Papa.parse(csvText, {
                header: false, // 使用原始矩阵模式，由 TableDataset 手动处理表头
                skipEmptyLines: 'greedy',
                complete: (results) => {
                    const dataset = new TableDataset();
                    if (results.data && results.data.length > 0) {
                        dataset.fromMatrix(results.data, true);
                    }
                    resolve(dataset);
                },
                error: (err) => reject(new Error(`CSV 解析失败: ${err.message}`))
            });
        });
    }
}

export { CSVConverter };
