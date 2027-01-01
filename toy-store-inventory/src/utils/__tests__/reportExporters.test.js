/* global Buffer */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  buildOrderInvoicePdfDoc,
  buildOrdersReportPdfDoc,
  buildOrdersWorkbook,
  buildProductsWorkbook,
  formatTegucigalpaDate,
  formatTegucigalpaTime,
  getTegucigalpaDateISO,
  parseTegucigalpaBoundary,
  resolveOrderFinancials,
} from '../reportExporters.js';

const deliveryMethods = [
  { id: 'del-std', name: 'Envío Estándar SPS', cost: 50 },
  { id: 'del-free', name: 'Recoger en Tienda', cost: 0 },
];

const getDeliveryName = (id) => deliveryMethods.find((m) => m.id === id)?.name || '';
const getDeliveryCost = (id) => deliveryMethods.find((m) => m.id === id)?.cost || 0;
const getDisplayId = (o) => o.order_id_custom || `JBS-${String(o.order_number || 0).padStart(5, '0')}`;

function buildSampleFixtures() {
  const caseA = {
    id: 'ord-a',
    order_id_custom: 'JBS-00101',
    date: '2026-12-31T23:45:00-06:00', // 2027-01-01T05:45:00Z en UTC -> debe ser 31/12/2026 en Tegucigalpa
    customerName: 'María José Ávila Peña',
    customerPhone: '50499887766',
    customerEmail: 'maria.ficticia@ejemplo.hn',
    customerAddress: 'Colonia Trejo, 12 Calle, 20 Avenida SO, Casa #45 frente al parque infantil, San Pedro Sula',
    status: 'Completado',
    deliveryMethodId: 'del-std',
    paymentMethod: 'Transferencia Bancaria',
    coupon: { code: 'BIENVENIDA10', discountType: 'percentage', discountValue: 10 },
    subtotal: 300,
    discountAmount: 30,
    deliveryCost: 50,
    total: 320,
    items: [
      {
        quantity: 2,
        price: 150,
        product: { id: 'p-1', sku: '00123', name: 'Gimnasio Musical para Bebé', sellingPrice: 150 },
      },
    ],
  };

  const caseB = {
    id: 'ord-b',
    order_id_custom: 'JBS-00102',
    date: '2027-01-01T00:15:00-06:00',
    customerName: '=CMD("calc")',
    customerPhone: '50488776655',
    customerEmail: 'carlos.ficticio@ejemplo.hn',
    customerAddress: 'Barrio El Benque',
    status: 'Pendiente',
    deliveryMethodId: 'del-std',
    paymentMethod: 'Efectivo contra entrega',
    subtotal: 450,
    discountAmount: 0,
    deliveryCost: 50,
    total: 500,
    items: [
      {
        quantity: 3,
        price: 150,
        product: { id: 'p-1', sku: '00123', name: 'Gimnasio Musical para Bebé', sellingPrice: 150 },
      },
    ],
  };

  const caseCancelled = {
    id: 'ord-c',
    order_id_custom: 'JBS-00103',
    date: '2026-12-30T15:20:00-06:00',
    customerName: '+50499112233',
    customerPhone: '50499112233',
    status: 'Cancelado',
    deliveryMethodId: 'del-free',
    paymentMethod: 'Tarjeta',
    subtotal: 123.45,
    adminDiscountValue: 23.45,
    adminDiscountType: 'fixed',
    adminDiscountAmount: 23.45,
    deliveryCost: 0,
    total: 100,
    items: [
      {
        quantity: 1,
        price: 123.45,
        product: { id: 'p-2', sku: '00045-A', name: 'Mordedor Silicona Orgánica Ñandú', sellingPrice: 123.45 },
      },
    ],
  };

  const caseDeleted = {
    ...caseCancelled,
    id: 'ord-d',
    order_id_custom: 'JBS-00104',
    status: 'Cancelado',
    isDeleted: true,
  };

  return { caseA, caseB, caseCancelled, caseDeleted };
}

describe('Misión 06: Reportes PDF y Excel (Exactitud, Históricos, Tipado y Paginación)', () => {
  it('1. Caso A (2x150 - 10% + envío 50 = L 320) y Caso B (3x150 + envío 50 = L 500)', () => {
    const { caseA, caseB } = buildSampleFixtures();
    const finA = resolveOrderFinancials(caseA, getDeliveryCost);
    assert.equal(finA.subtotal, 300);
    assert.equal(finA.couponDiscount, 30);
    assert.equal(finA.deliveryCost, 50);
    assert.equal(finA.total, 320);

    const finB = resolveOrderFinancials(caseB, getDeliveryCost);
    assert.equal(finB.subtotal, 450);
    assert.equal(finB.couponDiscount, 0);
    assert.equal(finB.deliveryCost, 50);
    assert.equal(finB.total, 500);
  });

  it('2. Preserva importes históricos cuando el precio vigente del producto cambia después del pedido', () => {
    const { caseA } = buildSampleFixtures();
    const mutatedOrder = {
      ...caseA,
      items: [
        {
          ...caseA.items[0],
          // El precio vigente subió de 150 a 299.99, pero item.price histórico sigue en 150
          product: { ...caseA.items[0].product, sellingPrice: 299.99, discountPrice: 279.99 },
        },
      ],
    };

    const { doc, financials } = buildOrderInvoicePdfDoc(jsPDF, autoTable, mutatedOrder, {
      getDisplayId,
      getDeliveryName,
      getDeliveryCost,
    });
    assert.equal(financials.subtotal, 300);
    assert.equal(financials.total, 320);

    const pdfBytes = Buffer.from(doc.output('arraybuffer'));
    assert.ok(pdfBytes.subarray(0, 5).toString('ascii') === '%PDF-', 'Debe generar un PDF válido');
    // Verificar que las cadenas históricas estén en el PDF y no el precio vigente 299.99
    const rawPdfText = pdfBytes.toString('latin1');
    assert.ok(rawPdfText.includes('150.00'), 'La factura PDF debe conservar el precio unitario histórico 150.00');
    assert.ok(rawPdfText.includes('320.00'), 'La factura PDF debe conservar el total histórico 320.00');
    assert.ok(!rawPdfText.includes('299.99'), 'La factura PDF NO debe usar el precio vigente posterior');
  });

  it('3. Fechas alrededor de medianoche en America/Tegucigalpa coinciden con filtros de día local', () => {
    const { caseA, caseB } = buildSampleFixtures();
    assert.equal(formatTegucigalpaDate(caseA.date), '31/12/2026');
    assert.equal(formatTegucigalpaTime(caseA.date), '23:45');
    assert.equal(formatTegucigalpaDate(caseB.date), '01/01/2027');
    assert.equal(formatTegucigalpaTime(caseB.date), '00:15');
    assert.equal(getTegucigalpaDateISO(new Date(caseA.date)), '2026-12-31');

    const start31 = parseTegucigalpaBoundary('2026-12-31', 'start');
    const end31 = parseTegucigalpaBoundary('2026-12-31', 'end');
    assert.ok(new Date(caseA.date) >= start31 && new Date(caseA.date) <= end31, '23:45 HN pertenece al 31/12/2026');
    assert.ok(!(new Date(caseB.date) >= start31 && new Date(caseB.date) <= end31), '00:15 HN del 01/01 no entra al 31/12');
  });

  it('4. Excel de Pedidos y Productos: reabre .xlsx real, conserva números, ceros iniciales en SKU/ID, neutraliza fórmulas y minimiza PII', () => {
    const { caseA, caseB, caseCancelled } = buildSampleFixtures();
    const ordersWbRes = buildOrdersWorkbook(XLSX, [caseA, caseB, caseCancelled], {
      activeTab: 'all',
      getDisplayId,
      getDeliveryName,
      getDeliveryCost,
      now: new Date(caseA.date),
    });

    const ordersBuffer = XLSX.write(ordersWbRes.workbook, { bookType: 'xlsx', type: 'buffer' });
    const reopenedOrders = XLSX.read(ordersBuffer, { type: 'buffer' });
    const ordersSheet = reopenedOrders.Sheets.Pedidos;

    // Verificar tipos numéricos reales en Total (col O = índice 14) y Subtotal (col I = índice 8)
    assert.equal(ordersSheet.I2.t, 'n');
    assert.equal(ordersSheet.I2.v, 300);
    assert.equal(ordersSheet.O2.t, 'n');
    assert.equal(ordersSheet.O2.v, 320);
    assert.equal(ordersSheet.O3.t, 'n');
    assert.equal(ordersSheet.O3.v, 500);
    assert.equal(ordersSheet.O4.t, 'n');
    assert.equal(ordersSheet.O4.v, 100);

    // Verificar neutralización de fórmulas en Cliente (=CMD("calc") y +50499112233)
    assert.equal(ordersSheet.B3.t, 's');
    assert.equal(ordersSheet.B3.f, undefined);
    assert.ok(String(ordersSheet.B3.v).startsWith("'="), 'Debe neutralizar prefijo = como texto');
    assert.equal(ordersSheet.B4.t, 's');
    assert.equal(ordersSheet.B4.f, undefined);
    assert.ok(String(ordersSheet.B4.v).startsWith("'+"), 'Debe neutralizar prefijo + como texto');

    // Verificar minimización de PII: no hay columna Correo y Teléfono está enmascarado
    const rowsOrdersJson = XLSX.utils.sheet_to_json(ordersSheet);
    assert.equal(rowsOrdersJson[0]['Correo'], undefined);
    assert.equal(rowsOrdersJson[0]['Teléfono'], '****7766');

    // Excel de Productos con SKU con ceros iniciales y textos con @ / -
    const sampleProducts = [
      { sku: '00123', name: 'Juguete Niño ñandú', categoryId: 'c1', brand: '@MarcaTest', description: '-Descripción larga', ageRange: '0-12m', costPrice: 80.5, sellingPrice: 150, discountPrice: 135, stock: 10, minStock: 2 },
      { sku: '=00999', name: 'Sonajero Azul', categoryId: 'c1', brand: 'Fisher', description: 'Seguro', ageRange: '0-6m', costPrice: 40, sellingPrice: 90, discountPrice: null, stock: 5, minStock: 1 },
    ];
    const prodWbRes = buildProductsWorkbook(XLSX, sampleProducts, {
      getCategoryName: () => 'Estimulación',
      includeCost: false,
    });
    const prodBuf = XLSX.write(prodWbRes.workbook, { bookType: 'xlsx', type: 'buffer' });
    const reopenedProds = XLSX.read(prodBuf, { type: 'buffer' });
    const prodSheet = reopenedProds.Sheets.Productos;

    assert.equal(prodSheet.A2.t, 's');
    assert.equal(prodSheet.A2.v, '00123', 'Debe preservar ceros iniciales en SKU');
    assert.equal(prodSheet.A3.t, 's');
    assert.equal(prodSheet.A3.f, undefined);
    assert.ok(String(prodSheet.A3.v).startsWith("'="), 'SKU con = debe quedar neutralizado como texto');
    assert.equal(prodSheet.D2.t, 's');
    assert.ok(String(prodSheet.D2.v).startsWith("'@"), 'Marca con @ debe quedar neutralizada como texto');

    // includeCost: false omite Precio Costo
    const prodJson = XLSX.utils.sheet_to_json(prodSheet);
    assert.equal(prodJson[0]['Precio Costo'], undefined);
    assert.equal(prodJson[0]['Precio Venta'], 150);
  });

  it('5. PDF multipágina (primera, intermedia y última página) genera paginación y totales coherentes', () => {
    const manyOrders = Array.from({ length: 75 }, (_, idx) => ({
      id: `ord-${idx + 1}`,
      order_id_custom: `JBS-${String(idx + 1).padStart(5, '0')}`,
      date: '2026-12-31T23:30:00-06:00',
      customerName: `Cliente Ficticio ${idx + 1} Ávila Ñandú con Nombre Largo`,
      customerPhone: '50499001122',
      status: idx % 2 === 0 ? 'Completado' : 'Enviado',
      deliveryMethodId: 'del-std',
      paymentMethod: 'Transferencia',
      total: 100.5,
      items: [{ quantity: 1, price: 50.5, product: { name: 'Producto', sellingPrice: 50.5 } }],
    }));

    const { doc, totalAmount } = buildOrdersReportPdfDoc(jsPDF, autoTable, manyOrders, {
      activeTab: 'all',
      getDisplayId,
      getDeliveryName,
      getDeliveryCost,
      now: new Date('2026-12-31T23:50:00-06:00'),
    });

    const pages = doc.getNumberOfPages();
    assert.ok(pages >= 3, `Se esperaban al menos 3 páginas en reporte de 75 pedidos, obtuvo ${pages}`);
    assert.equal(totalAmount, 75 * 100.5);

    const outDir = '/tmp/jbs-mision-06-samples';
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'reporte-multipagina-ficticio.pdf'), Buffer.from(doc.output('arraybuffer')));
  });
});
