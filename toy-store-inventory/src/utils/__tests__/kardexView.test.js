import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import * as XLSX from 'xlsx';

describe('Misión 02 - Kardex de Inventario (Conciliación, Excel y Feature Flag)', () => {
  it('1. Concilia saldo inicial + deltas = saldo final y genera/lee Excel sin pérdida', () => {
    const sampleRows = [
      { id: 1, sku: 'KDX-A', product_name: 'Prod A', movement_type: 'SALDO_INICIAL', previous_stock: 0, quantity_delta: 10, new_stock: 10, reason: 'Inicial', reference_id: 'p1', actor_scope: 'system' },
      { id: 2, sku: 'KDX-A', product_name: 'Prod A', movement_type: 'VENTA', previous_stock: 10, quantity_delta: -2, new_stock: 8, reason: 'Venta', reference_id: 'o1', actor_scope: 'public' },
      { id: 3, sku: 'KDX-A', product_name: 'Prod A', movement_type: 'EDICION_PEDIDO', previous_stock: 8, quantity_delta: -1, new_stock: 7, reason: 'Edición', reference_id: 'o1', actor_scope: 'admin' },
      { id: 4, sku: 'KDX-A', product_name: 'Prod A', movement_type: 'CANCELACION_PEDIDO', previous_stock: 7, quantity_delta: 3, new_stock: 10, reason: 'Cancelación', reference_id: 'o1', actor_scope: 'admin' },
      { id: 5, sku: 'KDX-A', product_name: 'Prod A', movement_type: 'REACTIVACION_PEDIDO', previous_stock: 10, quantity_delta: -3, new_stock: 7, reason: 'Reactivación', reference_id: 'o1', actor_scope: 'admin' }
    ];

    const opening = sampleRows[0].new_stock;
    const sumDeltas = sampleRows.slice(1).reduce((acc, r) => acc + r.quantity_delta, 0);
    const finalStock = opening + sumDeltas;
    assert.equal(opening, 10);
    assert.equal(sumDeltas, -3);
    assert.equal(finalStock, 7);

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(sampleRows.map((r) => ({
      'ID Movimiento': r.id,
      'SKU': r.sku,
      'Tipo': r.movement_type,
      'Saldo Anterior': r.previous_stock,
      'Cantidad': r.quantity_delta,
      'Saldo Posterior': r.new_stock
    })));
    XLSX.utils.book_append_sheet(wb, ws, 'Kardex');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const parsedWb = XLSX.read(buf, { type: 'buffer' });
    const parsedRows = XLSX.utils.sheet_to_json(parsedWb.Sheets.Kardex);

    assert.equal(parsedRows.length, sampleRows.length);
    assert.equal(parsedRows[4]['Saldo Posterior'], 7);
    assert.equal(parsedRows[4]['Cantidad'], -3);
  });

  it('2. La vista Kardex usa carga diferida de xlsx y puede apagarse con VITE_ENABLE_KARDEX_VIEW', () => {
    const kardexSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/Kardex.jsx'), 'utf8');
    const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.jsx'), 'utf8');
    const layoutSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/layouts/MainLayout.jsx'), 'utf8');

    assert.ok(kardexSrc.includes("import('xlsx')"), 'Kardex debe cargar xlsx de forma diferida');
    assert.ok(appSrc.includes('VITE_ENABLE_KARDEX_VIEW'), 'App.jsx debe permitir apagar la vista Kardex');
    assert.ok(layoutSrc.includes('VITE_ENABLE_KARDEX_VIEW'), 'MainLayout.jsx debe ocultar el enlace si se apaga');
  });
});
