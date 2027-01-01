import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';

describe('Misión 04 - Validación de Dependencias, Carga Diferida y Exportadores PDF/XLSX', () => {
  it('1. Verifica integridad de xlsx (SheetJS cdn.sheetjs.com) y licencias en package-lock.json', () => {
    const lock = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package-lock.json'), 'utf8'));
    const xlsxEntry = lock.packages['node_modules/xlsx'];
    assert.ok(xlsxEntry, 'Debe existir node_modules/xlsx en package-lock.json');
    assert.equal(xlsxEntry.version, '0.20.3');
    assert.equal(xlsxEntry.resolved, 'https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz');
    assert.ok(xlsxEntry.integrity.startsWith('sha512-'), 'Debe conservar integridad sha512');
    assert.equal(xlsxEntry.license, 'Apache-2.0');
  });

  it('2. Verifica carga diferida de jspdf y xlsx en orderExportService.js (Orders) y Products.jsx', () => {
    const ordersSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/Orders.jsx'), 'utf8');
    const orderExportSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/utils/orderExportService.js'), 'utf8');
    const productsSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/Products.jsx'), 'utf8');

    assert.ok(!/from\s+['"](?:jspdf|xlsx)['"]/.test(ordersSrc), 'Orders.jsx no debe importar estáticamente jspdf ni xlsx');
    assert.ok(orderExportSrc.includes("import('jspdf')"), 'orderExportService.js debe cargar jspdf de forma diferida');
    assert.ok(orderExportSrc.includes("import('xlsx')"), 'orderExportService.js debe cargar xlsx de forma diferida');
    assert.ok(productsSrc.includes("import('xlsx')"), 'Products.jsx debe cargar xlsx de forma diferida');
  });

  it('3. Exportación XLSX (0.20.3) genera y lee libro válido sin pérdida de datos', () => {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet([{ SKU: 'QA-1', Stock: 10, Precio: 250.5 }]);
    XLSX.utils.book_append_sheet(wb, ws, 'Productos');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const parsed = XLSX.read(buf, { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json(parsed.Sheets.Productos);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].SKU, 'QA-1');
    assert.equal(rows[0].Stock, 10);
  });

  it('4. Exportación PDF (jspdf + jspdf-autotable) genera documento PDF válido', () => {
    const doc = new jsPDF();
    autoTable(doc, {
      head: [['SKU', 'Producto', 'Total']],
      body: [['QA-1', 'Juguete QA', 'L. 250.00']]
    });
    const out = doc.output('arraybuffer');
    assert.ok(out.byteLength > 500, 'El PDF generado debe tener contenido válido');
  });
});
