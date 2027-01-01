import React from 'react';
import { Eye, Download, Send, Edit, Trash2, Truck, XCircle } from 'lucide-react';
import { getDisplayId } from '../../utils/orderHelpers';

export function OrdersTable({
  displayOrders,
  activeTab,
  dateFilter,
  savingOrder,
  onCancelOrder,
  onOpenShippingModal,
  onOpenModal,
  onGeneratePDF,
  onSendWhatsApp,
  onChangeTrash,
}) {
  return (
    <div className="table-responsive">
      <table className="data-table">
        <thead>
          <tr>
            <th style={{ whiteSpace: 'nowrap' }}>ID Pedido</th>
            <th>Cliente</th>
            <th style={{ whiteSpace: 'nowrap' }}>Fecha</th>
            <th style={{ whiteSpace: 'nowrap' }}>Hora</th>
            <th>Total</th>
            <th>Estado</th>
            <th>Acciones</th>
          </tr>
        </thead>
        <tbody>
          {displayOrders.map((order) => (
            <tr key={order.id} style={{ opacity: order.isDeleted ? 0.7 : 1 }}>
              <td
                data-label="ID Pedido"
                className="text-secondary"
                style={{ whiteSpace: 'nowrap', fontWeight: 'bold', color: 'var(--accent-primary)' }}
              >
                {getDisplayId(order)}
              </td>
              <td data-label="Cliente" style={{ color: 'var(--text-primary)' }}>
                <div style={{ fontWeight: 600 }}>{order.customerName}</div>
                {(order.customerEmail || order.customerPhone) && (
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '4px' }}>
                    {order.customerEmail ? order.customerEmail : ''}{' '}
                    {order.customerPhone ? `| 📞 ${order.customerPhone}` : ''}
                  </div>
                )}
                {order.customerAddress && (
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                    📍 {order.customerAddress}
                  </div>
                )}
              </td>
              <td data-label="Fecha" style={{ whiteSpace: 'nowrap' }}>
                {new Date(order.date).toLocaleDateString()}
              </td>
              <td data-label="Hora" style={{ whiteSpace: 'nowrap', color: 'var(--text-secondary)' }}>
                {new Date(order.date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </td>
              <td data-label="Total" className="highlight-price" style={{ whiteSpace: 'nowrap' }}>
                L. {Number(order.total).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </td>
              <td data-label="Estado">
                {order.isDeleted ? (
                  <span className="badge badge-danger">Eliminado</span>
                ) : (
                  <span
                    className={`badge ${
                      order.status === 'Completado'
                        ? 'badge-success'
                        : order.status === 'Cancelado'
                        ? 'badge-danger'
                        : 'badge-warning'
                    }`}
                  >
                    {order.status}
                  </span>
                )}
              </td>
              <td data-label="Acciones" className="actions-cell">
                {activeTab !== 'deleted' && activeTab !== 'cancelled' ? (
                  <>
                    {order.status !== 'Cancelado' && !order.isDeleted && (
                      <button
                        className="btn-icon cancel-btn"
                        title="Cancelar pedido"
                        disabled={savingOrder}
                        onClick={() => onCancelOrder(order)}
                      >
                        <XCircle size={20} strokeWidth={2.5} />
                      </button>
                    )}
                    <button className="btn-icon" title="Logística" onClick={() => onOpenShippingModal(order)}>
                      <Truck size={20} strokeWidth={2.5} />
                    </button>
                    <button className="btn-icon" title="Ver" onClick={() => onOpenModal(order, false)}>
                      <Eye size={20} strokeWidth={2.5} />
                    </button>
                    <button className="btn-icon" title="Editar" onClick={() => onOpenModal(order, true)}>
                      <Edit size={20} strokeWidth={2.5} />
                    </button>
                    <button className="btn-icon" title="PDF" onClick={() => onGeneratePDF(order)}>
                      <Download size={20} strokeWidth={2.5} />
                    </button>
                    <button className="btn-icon" title="WhatsApp" onClick={() => onSendWhatsApp(order)}>
                      <Send size={20} strokeWidth={2.5} />
                    </button>
                    {order.status === 'Cancelado' && (
                      <button
                        className="btn-icon danger"
                        title="Mover a papelera"
                        disabled={savingOrder}
                        onClick={() => onChangeTrash(order, 'archive')}
                      >
                        <Trash2 size={20} strokeWidth={2.5} />
                      </button>
                    )}
                  </>
                ) : activeTab === 'cancelled' ? (
                  <>
                    <button className="btn-icon" title="Ver" onClick={() => onOpenModal(order, false)}>
                      <Eye size={20} strokeWidth={2.5} />
                    </button>
                    <button
                      className="btn-icon danger"
                      title="Mover a papelera"
                      disabled={savingOrder}
                      onClick={() => onChangeTrash(order, 'archive')}
                    >
                      <Trash2 size={20} strokeWidth={2.5} />
                    </button>
                  </>
                ) : (
                  <>
                    <button className="btn-icon" title="Ver" onClick={() => onOpenModal(order, false)}>
                      <Eye size={20} strokeWidth={2.5} />
                    </button>
                    <button
                      className="btn-icon danger"
                      title="Eliminar permanentemente"
                      disabled={savingOrder || order.status !== 'Cancelado'}
                      onClick={() => onChangeTrash(order, 'purge')}
                    >
                      <Trash2 size={20} strokeWidth={2.5} />
                    </button>
                  </>
                )}
              </td>
            </tr>
          ))}
          {displayOrders.length === 0 && (
            <tr>
              <td colSpan="7" className="empty-state">
                {activeTab === 'all'
                  ? dateFilter !== 'all'
                    ? 'No hay pedidos en el período seleccionado.'
                    : 'No hay pedidos registrados.'
                  : activeTab === 'active'
                  ? 'No hay pedidos activos.'
                  : activeTab === 'shipped'
                  ? 'No hay pedidos enviados en curso.'
                  : activeTab === 'completed'
                  ? 'No hay pedidos completados recientes.'
                  : activeTab === 'cancelled'
                  ? 'No hay pedidos cancelados.'
                  : 'No hay pedidos eliminados en el registro.'}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
