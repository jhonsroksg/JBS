import {
  getDeliveryCost,
  getDeliveryName,
  getDisplayId,
} from './orderHelpers';
import {
  buildOrderInvoicePdfDoc,
  buildOrdersReportPdfDoc,
  buildOrdersWorkbook,
} from './reportExporters';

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
  const { doc, filename } = buildOrderInvoicePdfDoc(jsPDF, autoTable, order, {
    getDisplayId,
    getDeliveryName: (id) => getDeliveryName(id, deliveryMethods),
    getDeliveryCost: (id) => getDeliveryCost(id, deliveryMethods),
  });
  triggerBlobDownload(doc.output('blob'), filename);
}

export async function exportOrdersExcel(displayOrders, activeTab, deliveryMethods = []) {
  const XLSX = await import('xlsx');
  const { workbook, filename } = buildOrdersWorkbook(XLSX, displayOrders, {
    activeTab,
    getDisplayId,
    getDeliveryName: (id) => getDeliveryName(id, deliveryMethods),
    getDeliveryCost: (id) => getDeliveryCost(id, deliveryMethods),
  });

  const excelBuffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([excelBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  triggerBlobDownload(blob, filename);
}

export async function exportOrdersReportPdf(displayOrders, activeTab, deliveryMethods = []) {
  const jsPDF = (await import('jspdf')).default;
  const { default: autoTable } = await import('jspdf-autotable');
  const { doc, filename } = buildOrdersReportPdfDoc(jsPDF, autoTable, displayOrders, {
    activeTab,
    getDisplayId,
    getDeliveryName: (id) => getDeliveryName(id, deliveryMethods),
    getDeliveryCost: (id) => getDeliveryCost(id, deliveryMethods),
  });
  triggerBlobDownload(doc.output('blob'), filename);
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
