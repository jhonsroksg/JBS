/**
 * Utilidades puras de generación de reportes PDF y Excel para JOA BABY SHOP.
 * Garantiza importes históricos, fechas en America/Tegucigalpa,
 * tipado seguro en Excel (sin formula injection) y paginación legible en PDF.
 */

export const REPORT_TIMEZONE = 'America/Tegucigalpa';
const FORMULA_PREFIX_RE = /^\s*[=+\-@\t\r]/;

/**
 * Redondea un número monetario a 2 decimales.
 * @param {number|string} value
 * @returns {number}
 */
export function roundMoney(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

/**
 * Formatea un monto en Lempiras con separador de miles y 2 decimales.
 * @param {number|string} value
 * @returns {string}
 */
export function formatCurrencyHNL(value) {
  return `L. ${roundMoney(value).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * Formatea fecha (DD/MM/YYYY) en America/Tegucigalpa.
 * @param {string|number|Date} dateInput
 * @returns {string}
 */
export function formatTegucigalpaDate(dateInput) {
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return 'N/A';
  return new Intl.DateTimeFormat('es-HN', {
    timeZone: REPORT_TIMEZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(d);
}

/**
 * Formatea hora (HH:MM) en formato 24h en America/Tegucigalpa.
 * @param {string|number|Date} dateInput
 * @returns {string}
 */
export function formatTegucigalpaTime(dateInput) {
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return 'N/A';
  return new Intl.DateTimeFormat('es-HN', {
    timeZone: REPORT_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

/**
 * Formatea fecha y hora en America/Tegucigalpa.
 * @param {string|number|Date} dateInput
 * @returns {string}
 */
export function formatTegucigalpaDateTime(dateInput) {
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return 'N/A';
  return `${formatTegucigalpaDate(d)} ${formatTegucigalpaTime(d)}`;
}

/**
 * Retorna la fecha YYYY-MM-DD vigente en America/Tegucigalpa (UTC-6 sin DST).
 * @param {Date} [now]
 * @returns {string}
 */
export function getTegucigalpaDateISO(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: REPORT_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

/**
 * Convierte un YYYY-MM-DD a instante límite (inicio o fin de día) en America/Tegucigalpa (-06:00).
 * @param {string} isoDate
 * @param {'start'|'end'} bound
 * @returns {Date}
 */
export function parseTegucigalpaBoundary(isoDate, bound = 'start') {
  const suffix = bound === 'end' ? 'T23:59:59.999-06:00' : 'T00:00:00.000-06:00';
  return new Date(`${isoDate}${suffix}`);
}

/**
 * Neutraliza cadenas de usuario que podrían interpretarse como fórmulas en Excel/CSV.
 * @param {unknown} value
 * @returns {string}
 */
export function sanitizeExcelText(value) {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (!str) return '';
  if (FORMULA_PREFIX_RE.test(str)) {
    return `'${str}`;
  }
  return str;
}

/**
 * Enmascara teléfono en reportes resumidos dejando únicamente los últimos 4 dígitos.
 * @param {string} phone
 * @returns {string}
 */
export function maskPhoneForReport(phone) {
  if (!phone) return 'N/A';
  const digits = String(phone).replace(/\D/g, '');
  if (digits.length <= 4) return '****';
  return `****${digits.slice(-4)}`;
}

/**
 * Normaliza texto para fuentes WinAnsi estándar de jsPDF (elimina caracteres de control/emojis rotos
 * conservando tildes, ñ, ü y signos de puntuación en español).
 * @param {unknown} value
 * @returns {string}
 */
export function sanitizePdfText(value) {
  if (value === null || value === undefined) return '';
  const withoutEmoji = String(value).replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}]/gu, '');
  return Array.from(withoutEmoji)
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 127);
    })
    .join('')
    .trim();
}

/**
 * Obtiene el precio unitario histórico de un renglón del pedido sin sobreescribirlo
 * con cambios posteriores del catálogo si ya existe `item.price` o `item.unitPrice`.
 * @param {object} item
 * @returns {number}
 */
export function getHistoricalItemPrice(item) {
  if (!item || typeof item !== 'object') return 0;
  if (item.price !== undefined && item.price !== null && item.price !== '') {
    return roundMoney(item.price);
  }
  if (item.unitPrice !== undefined && item.unitPrice !== null && item.unitPrice !== '') {
    return roundMoney(item.unitPrice);
  }
  const prod = item.product || {};
  if (prod.discountPrice !== undefined && prod.discountPrice !== null && prod.discountPrice !== '' && Number(prod.discountPrice) > 0) {
    return roundMoney(prod.discountPrice);
  }
  return roundMoney(prod.sellingPrice || 0);
}

/**
 * Resuelve los totales financieros de un pedido priorizando importes históricos guardados.
 * @param {object} order
 * @param {(methodId: string) => number} [getDeliveryCost]
 * @returns {{ subtotal: number, couponDiscount: number, adminDiscount: number, deliveryCost: number, total: number }}
 */
export function resolveOrderFinancials(order, getDeliveryCost = () => 0) {
  const items = Array.isArray(order?.items) ? order.items : [];
  const computedSubtotal = roundMoney(
    items.reduce((acc, item) => acc + (Number(item.quantity || 0) * getHistoricalItemPrice(item)), 0)
  );

  const subtotal = (order?.subtotal !== undefined && order?.subtotal !== null && order?.subtotal !== '')
    ? roundMoney(order.subtotal)
    : computedSubtotal;

  let couponDiscount = 0;
  if (order?.discountAmount !== undefined && order?.discountAmount !== null && order?.discountAmount !== '') {
    couponDiscount = roundMoney(order.discountAmount);
  } else if (order?.coupon) {
    couponDiscount = order.coupon.discountType === 'percentage'
      ? roundMoney(subtotal * (Number(order.coupon.discountValue || 0) / 100))
      : roundMoney(order.coupon.discountValue || 0);
  }

  let adminDiscount = 0;
  if (order?.adminDiscountAmount !== undefined && order?.adminDiscountAmount !== null && order?.adminDiscountAmount !== '') {
    adminDiscount = roundMoney(order.adminDiscountAmount);
  } else if (Number(order?.adminDiscountValue || 0) > 0) {
    const val = Number(order.adminDiscountValue || 0);
    adminDiscount = order.adminDiscountType === 'percentage'
      ? roundMoney(subtotal * (val / 100))
      : roundMoney(val);
  }

  const deliveryCost = (order?.deliveryCost !== undefined && order?.deliveryCost !== null && order?.deliveryCost !== '')
    ? roundMoney(order.deliveryCost)
    : roundMoney(getDeliveryCost(order?.deliveryMethodId));

  const total = (order?.total !== undefined && order?.total !== null && order?.total !== '')
    ? roundMoney(order.total)
    : roundMoney(Math.max(0, subtotal - couponDiscount - adminDiscount) + deliveryCost);

  return { subtotal, couponDiscount, adminDiscount, deliveryCost, total };
}

/**
 * Forza que columnas de código en una hoja SheetJS permanezcan como tipo texto ('s')
 * conservando ceros iniciales.
 * @param {object} worksheet
 * @param {number[]} textColIndices
 */
export function enforceTextColumns(worksheet, textColIndices = []) {
  if (!worksheet || !worksheet['!ref'] || textColIndices.length === 0) return;
  const colSet = new Set(textColIndices);
  for (const key of Object.keys(worksheet)) {
    if (key.startsWith('!')) continue;
    const match = key.match(/^([A-Z]+)(\d+)$/);
    if (!match) continue;
    const rowIdx = Number(match[2]);
    if (rowIdx <= 1) continue; // Saltar encabezado
    const colLetters = match[1];
    let colIdx = 0;
    for (let i = 0; i < colLetters.length; i++) {
      colIdx = colIdx * 26 + (colLetters.charCodeAt(i) - 64);
    }
    colIdx -= 1;
    if (colSet.has(colIdx)) {
      const cell = worksheet[key];
      if (cell) {
        cell.t = 's';
        cell.v = sanitizeExcelText(cell.v);
        delete cell.w;
        delete cell.f;
      }
    }
  }
}

/**
 * Construye el libro Excel de pedidos filtrados con tipos seguros y sin formula injection.
 */
export function buildOrdersWorkbook(XLSX, orders, {
  activeTab = 'all',
  getDisplayId,
  getDeliveryName = () => '',
  getDeliveryCost = () => 0,
  now = new Date(),
}) {
  const data = (orders || []).map((order) => {
    const fin = resolveOrderFinancials(order, getDeliveryCost);
    return {
      'ID Pedido': sanitizeExcelText(getDisplayId(order)),
      'Cliente': sanitizeExcelText(order.customerName || ''),
      'Teléfono': sanitizeExcelText(maskPhoneForReport(order.customerPhone)),
      'Fecha': formatTegucigalpaDate(order.date),
      'Hora': formatTegucigalpaTime(order.date),
      'Estado': sanitizeExcelText(order.status || ''),
      'Envío': sanitizeExcelText(getDeliveryName(order.deliveryMethodId) || 'N/A'),
      'Pago': sanitizeExcelText(order.paymentMethod || 'N/A'),
      'Subtotal (L.)': fin.subtotal,
      'Cupón': sanitizeExcelText(order.coupon ? order.coupon.code : 'N/A'),
      'Descuento Cupón (L.)': fin.couponDiscount,
      'Descuento Admin (%)': order.adminDiscountType === 'percentage' ? roundMoney(order.adminDiscountValue || 0) : 0,
      'Descuento Admin (L.)': fin.adminDiscount,
      'Costo Envío (L.)': fin.deliveryCost,
      'Total (L.)': fin.total,
    };
  });

  const worksheet = XLSX.utils.json_to_sheet(data);
  worksheet['!cols'] = [
    { wch: 14 }, { wch: 24 }, { wch: 14 }, { wch: 12 }, { wch: 8 },
    { wch: 13 }, { wch: 18 }, { wch: 20 }, { wch: 14 }, { wch: 12 },
    { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 16 }, { wch: 14 },
  ];
  // Columnas 0 (ID Pedido), 1 (Cliente), 2 (Teléfono), 5 (Estado), 6 (Envío), 7 (Pago), 9 (Cupón) como texto explícito
  enforceTextColumns(worksheet, [0, 1, 2, 5, 6, 7, 9]);

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Pedidos');

  return {
    workbook,
    sheetName: 'Pedidos',
    filename: `Pedidos_${activeTab}_${getTegucigalpaDateISO(now)}.xlsx`,
    rows: data,
  };
}

/**
 * Construye el libro Excel del catálogo de productos filtrados.
 */
export function buildProductsWorkbook(XLSX, products, {
  getCategoryName = () => '',
  includeCost = true,
  now = new Date(),
}) {
  const data = (products || []).map((p) => {
    const row = {
      'SKU': sanitizeExcelText(p.sku ?? ''),
      'Nombre': sanitizeExcelText(p.name ?? ''),
      'Categoría': sanitizeExcelText(getCategoryName(p.categoryId) || ''),
      'Marca': sanitizeExcelText(p.brand ?? ''),
      'Descripción': sanitizeExcelText(p.description ?? ''),
      'Rango de Edad': sanitizeExcelText(p.ageRange ?? ''),
    };
    if (includeCost) {
      row['Precio Costo'] = roundMoney(p.costPrice || 0);
    }
    row['Precio Venta'] = roundMoney(p.sellingPrice || 0);
    row['Precio Oferta'] = (p.discountPrice !== null && p.discountPrice !== undefined && p.discountPrice !== '' && Number(p.discountPrice) > 0)
      ? roundMoney(p.discountPrice)
      : '';
    row['Stock'] = Number.isFinite(Number(p.stock)) ? Number(p.stock) : 0;
    if (includeCost && p.stock_revision != null) row['Versión stock'] = String(p.stock_revision);
    row['Stock Mínimo'] = Number.isFinite(Number(p.minStock)) ? Number(p.minStock) : 0;
    return row;
  });

  const worksheet = XLSX.utils.json_to_sheet(data);
  worksheet['!cols'] = includeCost
    ? [{ wch: 14 }, { wch: 35 }, { wch: 20 }, { wch: 18 }, { wch: 40 }, { wch: 15 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 8 }, { wch: 14 }]
    : [{ wch: 14 }, { wch: 35 }, { wch: 20 }, { wch: 18 }, { wch: 40 }, { wch: 15 }, { wch: 14 }, { wch: 14 }, { wch: 8 }, { wch: 14 }];

  // Columnas 0..5 siempre texto (preserva SKU con ceros iniciales y neutraliza fórmulas)
  enforceTextColumns(worksheet, [0, 1, 2, 3, 4, 5]);

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Productos');

  return {
    workbook,
    sheetName: 'Productos',
    filename: `Catalogo_Productos_${getTegucigalpaDateISO(now)}.xlsx`,
    rows: data,
  };
}

/**
 * Genera el PDF individual de factura de un pedido usando precios históricos y saltos de página limpios.
 */
export function buildOrderInvoicePdfDoc(JsPDF, autoTable, order, {
  getDisplayId,
  getDeliveryName = () => '',
  getDeliveryCost = () => 0,
}) {
  const doc = new JsPDF();
  const orderId = sanitizePdfText(getDisplayId(order));
  const fin = resolveOrderFinancials(order, getDeliveryCost);

  doc.setFontSize(20);
  doc.text('Factura de Pedido', 14, 20);

  doc.setFontSize(11);
  doc.setTextColor(100);
  doc.text(`ID Pedido: #${orderId}`, 14, 29);
  doc.text(`Fecha (HN): ${formatTegucigalpaDateTime(order.date)}`, 14, 36);

  doc.setTextColor(0);
  doc.setFontSize(13);
  doc.text('Datos del Cliente:', 14, 47);
  doc.setFontSize(10.5);
  doc.setFont('helvetica', 'normal');

  let currentY = 54;
  const writeWrappedLine = (label, val) => {
    const lines = doc.splitTextToSize(`${label}: ${sanitizePdfText(val || 'N/A')}`, 180);
    doc.text(lines, 14, currentY);
    currentY += lines.length * 5.5 + 1.5;
  };

  writeWrappedLine('Nombre', order.customerName || 'N/A');
  writeWrappedLine('Teléfono', order.customerPhone || 'N/A');
  writeWrappedLine('Dirección', order.customerAddress || 'N/A');

  if (order.deliveryMethodId) {
    writeWrappedLine('Envío', getDeliveryName(order.deliveryMethodId) || 'N/A');
  }
  if (order.shippingCompany || order.trackingNumber) {
    const tracking = order.trackingNumber ? ` (Tracking: ${sanitizePdfText(order.trackingNumber)})` : '';
    writeWrappedLine('Transporte', `${order.shippingCompany || 'N/A'}${tracking}`);
  }
  if (order.paymentMethod) {
    writeWrappedLine('Pago', order.paymentMethod);
  }

  const items = Array.isArray(order.items) ? order.items : [];
  const tableData = items.length > 0
    ? items.map((item) => {
        const unitPrice = getHistoricalItemPrice(item);
        const qty = Number(item.quantity || 0);
        const sku = item.product?.sku ? `[${sanitizePdfText(item.product.sku)}] ` : '';
        return [
          `${sku}${sanitizePdfText(item.product?.name || 'Producto')}`,
          qty,
          formatCurrencyHNL(unitPrice),
          formatCurrencyHNL(qty * unitPrice),
        ];
      })
    : [['Sin detalle de artículos', '-', '-', formatCurrencyHNL(fin.subtotal)]];

  const footData = [
    ['', '', 'Subtotal:', formatCurrencyHNL(fin.subtotal)],
  ];
  if (fin.couponDiscount > 0 || order.coupon) {
    const codeLabel = order.coupon?.code ? ` (${sanitizePdfText(order.coupon.code)})` : '';
    footData.push(['', '', `Cupón${codeLabel}:`, `- ${formatCurrencyHNL(fin.couponDiscount)}`]);
  }
  if (fin.adminDiscount > 0) {
    const pctLabel = order.adminDiscountType === 'percentage' ? ` (${order.adminDiscountValue}%)` : '';
    footData.push(['', '', `Descuento Admin${pctLabel}:`, `- ${formatCurrencyHNL(fin.adminDiscount)}`]);
  }
  if (fin.deliveryCost > 0 || order.deliveryMethodId) {
    const delName = getDeliveryName(order.deliveryMethodId);
    const delLabel = delName ? ` (${sanitizePdfText(delName)})` : '';
    footData.push(['', '', `Envío${delLabel}:`, formatCurrencyHNL(fin.deliveryCost)]);
  }
  footData.push(['', '', 'Total Factura:', formatCurrencyHNL(fin.total)]);

  autoTable(doc, {
    startY: Math.max(currentY + 4, 88),
    head: [['Descripción', 'Cantidad', 'Precio Unitario', 'Total']],
    body: tableData,
    foot: footData,
    showHead: 'everyPage',
    showFoot: 'lastPage',
    theme: 'grid',
    styles: { fontSize: 9.5, overflow: 'linebreak' },
    columnStyles: {
      0: { cellWidth: 96 },
      1: { halign: 'center', cellWidth: 22 },
      2: { halign: 'right', cellWidth: 32 },
      3: { halign: 'right', cellWidth: 32 },
    },
    headStyles: { fillColor: [41, 128, 185] },
    footStyles: { fillColor: [240, 240, 240], textColor: [0, 0, 0], fontStyle: 'bold' },
    margin: { bottom: 18 },
  });

  const totalPages = doc.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setFontSize(8.5);
    doc.setTextColor(120);
    doc.text(`Página ${i} de ${totalPages}`, 14, doc.internal.pageSize.getHeight() - 8);
  }

  return {
    doc,
    filename: `Factura_${orderId}.pdf`,
    financials: fin,
  };
}

/**
 * Genera el reporte general PDF en horizontal para el conjunto filtrado de pedidos.
 */
export function buildOrdersReportPdfDoc(JsPDF, autoTable, orders, {
  activeTab = 'all',
  getDisplayId,
  getDeliveryName = () => '',
  getDeliveryCost = () => 0,
  now = new Date(),
}) {
  const doc = new JsPDF('landscape');
  const tabLabel = {
    all: 'TODOS',
    active: 'ACTIVOS',
    shipped: 'ENVIADOS',
    completed: 'COMPLETADOS',
    cancelled: 'CANCELADOS',
    deleted: 'ELIMINADOS',
  }[activeTab] || String(activeTab).toUpperCase();

  doc.setFontSize(16);
  doc.text(`Reporte de Pedidos - ${tabLabel}`, 14, 18);
  doc.setFontSize(10);
  doc.text(`Generado (HN): ${formatTegucigalpaDateTime(now)}   |   Total: ${orders.length} pedidos`, 14, 26);

  let totalAmount = 0;
  const tableData = (orders || []).map((order) => {
    const fin = resolveOrderFinancials(order, getDeliveryCost);
    totalAmount = roundMoney(totalAmount + fin.total);
    return [
      sanitizePdfText(getDisplayId(order)),
      sanitizePdfText(order.customerName || ''),
      formatTegucigalpaDate(order.date),
      formatTegucigalpaTime(order.date),
      sanitizePdfText(order.status || ''),
      sanitizePdfText(getDeliveryName(order.deliveryMethodId) || 'N/A'),
      sanitizePdfText(order.paymentMethod || 'N/A'),
      formatCurrencyHNL(fin.total),
    ];
  });

  autoTable(doc, {
    startY: 32,
    head: [['ID', 'Cliente', 'Fecha', 'Hora', 'Estado', 'Envío', 'Pago', 'Total']],
    body: tableData,
    foot: [['', '', '', '', '', '', `Total (${orders.length} pedidos):`, formatCurrencyHNL(totalAmount)]],
    showHead: 'everyPage',
    showFoot: 'lastPage',
    theme: 'grid',
    headStyles: { fillColor: [34, 193, 195], textColor: 255, fontStyle: 'bold' },
    footStyles: { fillColor: [240, 248, 250], textColor: [0, 0, 0], fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [245, 250, 252] },
    styles: { fontSize: 9, overflow: 'linebreak' },
    columnStyles: {
      7: { halign: 'right' },
    },
    margin: { bottom: 18 },
  });

  const totalPages = doc.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setFontSize(8.5);
    doc.setTextColor(120);
    doc.text(`Página ${i} de ${totalPages}`, 14, doc.internal.pageSize.getHeight() - 8);
  }

  return {
    doc,
    filename: `Reporte_Pedidos_${tabLabel}_${getTegucigalpaDateISO(now)}.pdf`,
    totalAmount,
  };
}
