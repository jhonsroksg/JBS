import {
  calculateOrderTotals,
  calculateTotalItems,
  getDeliveryCost,
  getDeliveryName,
  getDisplayId,
} from './orderHelpers';

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  setTimeout(() => {
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }, 200);
}

export async function exportOrderInvoicePdf(order, deliveryMethods = []) {
  const jsPDF = (await import('jspdf')).default;
  const { default: autoTable } = await import('jspdf-autotable');

  const doc = new jsPDF();
  const orderId = getDisplayId(order);

  doc.setFontSize(22);
  doc.text('Factura de Pedido', 14, 22);

  doc.setFontSize(12);
  doc.setTextColor(100);
  doc.text(`ID Pedido: #${orderId}`, 14, 32);
  doc.text(`Fecha: ${new Date(order.date).toLocaleString()}`, 14, 40);

  doc.setTextColor(0);
  doc.setFontSize(14);
  doc.text('Datos del Cliente:', 14, 52);
  doc.setFontSize(12);
  doc.setFont('helvetica', 'normal');
  doc.text(`Nombre: ${order.customerName}`, 14, 60);
  doc.text(`Teléfono: ${order.customerPhone || 'N/A'}`, 14, 68);
  doc.text(`Dirección: ${order.customerAddress || 'N/A'}`, 14, 76);

  let currentY = 84;
  if (order.deliveryMethodId) {
    doc.text(`Envío: ${getDeliveryName(order.deliveryMethodId, deliveryMethods)}`, 14, currentY);
    currentY += 8;
  }
  if (order.shippingCompany || order.trackingNumber) {
    doc.text(
      `Transporte: ${order.shippingCompany || 'N/A'} ${order.trackingNumber ? `(Tracking: ${order.trackingNumber})` : ''}`,
      14,
      currentY
    );
    currentY += 8;
  }
  if (order.paymentMethod) {
    doc.text(`Pago: ${order.paymentMethod}`, 14, currentY);
  }

  const fmtMoney = (v) =>
    Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const tableData =
    order.items && order.items.length > 0
      ? order.items.map((item) => {
          const price = Number(item.product?.discountPrice || item.product?.sellingPrice || 0);
          return [item.product?.name || 'Producto', item.quantity, `L. ${fmtMoney(price)}`, `L. ${fmtMoney(item.quantity * price)}`];
        })
      : [['Sin detalle de artículos', '-', '-', `L. ${fmtMoney(calculateTotalItems(order.items))}`]];

  const footData = [['', '', 'Subtotal:', `L. ${fmtMoney(calculateTotalItems(order.items))}`]];

  if (order.coupon) {
    footData.push(['', '', `Cupón (${order.coupon.code}):`, `- L. ${fmtMoney(order.discountAmount || 0)}`]);
  }

  if (order.adminDiscountValue > 0) {
    const adminDisc = calculateOrderTotals(
      order.items,
      order.deliveryMethodId,
      deliveryMethods,
      order.coupon,
      order.adminDiscountValue,
      order.adminDiscountType
    ).adminDiscountAmount;
    footData.push([
      '',
      '',
      `Descuento Admin${order.adminDiscountType === 'percentage' ? ` (${order.adminDiscountValue}%)` : ''}:`,
      `- L. ${fmtMoney(adminDisc || 0)}`,
    ]);
  }

  if (order.deliveryMethodId) {
    footData.push([
      '',
      '',
      `Envío (${getDeliveryName(order.deliveryMethodId, deliveryMethods)}):`,
      `L. ${fmtMoney(getDeliveryCost(order.deliveryMethodId, deliveryMethods))}`,
    ]);
  }
  footData.push(['', '', 'Total Factura:', `L. ${fmtMoney(order.total)}`]);

  autoTable(doc, {
    startY: 105,
    head: [['Descripción', 'Cantidad', 'Precio Unitario', 'Total']],
    body: tableData,
    foot: footData,
    theme: 'grid',
    headStyles: { fillColor: [41, 128, 185] },
    footStyles: { fillColor: [240, 240, 240], textColor: [0, 0, 0], fontStyle: 'bold' },
  });

  triggerBlobDownload(doc.output('blob'), `Factura_${orderId}.pdf`);
}

export async function exportOrdersExcel(displayOrders, activeTab, deliveryMethods = []) {
  const XLSX = await import('xlsx');
  const data = displayOrders.map((order) => ({
    'ID Pedido': getDisplayId(order),
    'Cliente': order.customerName || '',
    'Correo': order.customerEmail || 'N/A',
    'Teléfono': order.customerPhone || 'N/A',
    'Fecha': new Date(order.date).toLocaleDateString(),
    'Hora': new Date(order.date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    'Estado': order.status || '',
    'Envío': getDeliveryName(order.deliveryMethodId, deliveryMethods) || 'N/A',
    'Pago': order.paymentMethod || 'N/A',
    'Subtotal (L.)': Number(order.subtotal || calculateTotalItems(order.items) || 0).toFixed(2),
    'Cupón': order.coupon ? order.coupon.code : 'N/A',
    'Descuento Cupón (L.)': order.discountAmount ? Number(order.discountAmount).toFixed(2) : '0.00',
    'Descuento Admin (%)': order.adminDiscountType === 'percentage' ? order.adminDiscountValue : '0',
    'Descuento Admin (L.)': calculateOrderTotals(
      order.items,
      order.deliveryMethodId,
      deliveryMethods,
      order.coupon,
      order.adminDiscountValue,
      order.adminDiscountType
    ).adminDiscountAmount.toFixed(2),
    'Total (L.)': Number(order.total || 0).toFixed(2),
  }));

  const worksheet = XLSX.utils.json_to_sheet(data);
  worksheet['!cols'] = [
    { wch: 10 }, { wch: 24 }, { wch: 26 }, { wch: 14 }, { wch: 12 }, { wch: 8 },
    { wch: 12 }, { wch: 16 }, { wch: 22 }, { wch: 14 }, { wch: 10 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 14 },
  ];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Pedidos');

  const excelBuffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([excelBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  triggerBlobDownload(blob, `Pedidos_${activeTab}_${new Date().toISOString().split('T')[0]}.xlsx`);
}

export async function exportOrdersReportPdf(displayOrders, activeTab, deliveryMethods = []) {
  const jsPDF = (await import('jspdf')).default;
  const { default: autoTable } = await import('jspdf-autotable');

  const doc = new jsPDF('landscape');
  const tabLabel =
    { all: 'TODOS', active: 'ACTIVOS', shipped: 'ENVIADOS', completed: 'COMPLETADOS', cancelled: 'CANCELADOS', deleted: 'ELIMINADOS' }[activeTab] ||
    activeTab.toUpperCase();
  doc.setFontSize(16);
  doc.text(`Reporte de Pedidos - ${tabLabel}`, 14, 18);
  doc.setFontSize(10);
  doc.text(`Generado: ${new Date().toLocaleString()}   |   Total: ${displayOrders.length} pedidos`, 14, 26);

  const tableData = displayOrders.map((order) => [
    getDisplayId(order),
    order.customerName || '',
    new Date(order.date).toLocaleDateString(),
    new Date(order.date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    order.status || '',
    getDeliveryName(order.deliveryMethodId, deliveryMethods) || 'N/A',
    order.paymentMethod || 'N/A',
    `L. ${Number(order.total || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
  ]);

  autoTable(doc, {
    startY: 32,
    head: [['ID', 'Cliente', 'Fecha', 'Hora', 'Estado', 'Envío', 'Pago', 'Total']],
    body: tableData,
    theme: 'grid',
    headStyles: { fillColor: [34, 193, 195], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [245, 250, 252] },
    styles: { fontSize: 9 },
  });

  triggerBlobDownload(doc.output('blob'), `Reporte_Pedidos_${tabLabel}_${new Date().toISOString().split('T')[0]}.pdf`);
}

export function exportOrdersWord(displayOrders, activeTab, deliveryMethods = []) {
  const tabLabel =
    { all: 'TODOS', active: 'ACTIVOS', shipped: 'ENVIADOS', completed: 'COMPLETADOS', cancelled: 'CANCELADOS', deleted: 'ELIMINADOS' }[activeTab] ||
    activeTab.toUpperCase();
  const htmlContent = `
    <html xmlns:o='urn:schemas-microsoft-com:office:office' xmlns:w='urn:schemas-microsoft-com:office:word' xmlns='http://www.w3.org/TR/REC-html40'>
    <head><meta charset='utf-8'><title>Reporte de Pedidos</title></head>
    <body>
      <h2>Reporte de Pedidos &mdash; ${tabLabel}</h2>
      <p>Generado: ${new Date().toLocaleString()} | Total: ${displayOrders.length} pedidos</p>
      <table border="1" cellpadding="8" cellspacing="0" style="border-collapse:collapse;width:100%;font-family:sans-serif;font-size:12px;">
        <thead>
          <tr style="background-color:#22C1C3;color:white;">
            <th>ID Pedido</th><th>Cliente</th><th>Tel&eacute;fono</th>
            <th>Fecha</th><th>Hora</th><th>Estado</th><th>Env&iacute;o</th><th>Pago</th><th>Total</th>
          </tr>
        </thead>
        <tbody>
          ${displayOrders
            .map(
              (order, i) => `
            <tr style="background-color:${i % 2 === 0 ? '#f9f9f9' : '#ffffff'}">
              <td>${getDisplayId(order)}</td>
              <td>${order.customerName || ''}</td>
              <td>${order.customerPhone || 'N/A'}</td>
              <td>${new Date(order.date).toLocaleDateString()}</td>
              <td>${new Date(order.date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td>
              <td style="font-weight:bold;">${order.status || ''}</td>
              <td>${getDeliveryName(order.deliveryMethodId, deliveryMethods) || 'N/A'}</td>
              <td>${order.paymentMethod || 'N/A'}</td>
              <td style="color:green;font-weight:bold;">L. ${Number(order.total || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
            </tr>`
            )
            .join('')}
        </tbody>
      </table>
    </body>
    </html>`;

  const blob = new Blob(['\ufeff', htmlContent], { type: 'application/msword' });
  triggerBlobDownload(blob, `Reporte_Pedidos_${tabLabel}_${new Date().toISOString().split('T')[0]}.doc`);
}
