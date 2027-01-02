import React, { useEffect } from 'react';
import { Truck, X, Save } from 'lucide-react';
import { ORDER_INPUT_STYLE, getAvailableOrderStatuses } from '../../utils/orderHelpers';

export function ShippingQuickModal({
  shippingOrder,
  orders,
  deliveryMethods,
  orderStatuses,
  savingOrder,
  onClose,
  onChangeDelivery,
  onChangeField,
  onSave,
}) {
  useEffect(() => {
    if (!shippingOrder) return;
    const handleEsc = (e) => {
      if (e.key === 'Escape' && !savingOrder) onClose?.();
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [shippingOrder, savingOrder, onClose]);

  if (!shippingOrder) return null;
  const currentStatus = orders.find((o) => o.id === shippingOrder.id)?.status;
  const statusChoices = getAvailableOrderStatuses(currentStatus, orderStatuses);

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Gestión Rápida de Despacho"
      onClick={onClose}
      style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px', zIndex: 1000 }}
    >
      <div
        className="modal-content glass-panel"
        onClick={(e) => e.stopPropagation()}
        style={{ width: '100%', maxWidth: '500px', display: 'flex', flexDirection: 'column', padding: 0, overflow: 'hidden' }}
      >
        <div
          className="modal-header"
          style={{ padding: '20px 24px 16px', borderBottom: '1px solid var(--border-color)', margin: 0, flexShrink: 0, background: 'var(--bg-tertiary)' }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h2 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Truck size={24} style={{ color: 'var(--accent-primary)' }} />
              Gestión Rápida de Despacho
            </h2>
            <button className="btn-icon" onClick={onClose} aria-label="Cerrar despacho">
              <X />
            </button>
          </div>
          <p style={{ margin: '8px 0 0 0', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
            Pedido #{shippingOrder.id.split('_')[2] || shippingOrder.id} - {shippingOrder.customerName}
          </p>
        </div>

        <div className="modal-form" style={{ display: 'flex', flexDirection: 'column', gap: '20px', overflowY: 'auto', flex: 1, padding: '24px' }}>
          <div>
            <label style={{ display: 'block', marginBottom: '8px', color: 'var(--text-secondary)', fontSize: '0.95rem' }}>
              🚚 Cambiar Método de Envío
            </label>
            <select
              style={ORDER_INPUT_STYLE}
              value={shippingOrder.deliveryMethodId || ''}
              onChange={(e) => onChangeDelivery(e.target.value)}
            >
              <option value="">-- Sin Servicio de Envío --</option>
              {deliveryMethods.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} (+L. {Number(m.cost).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label style={{ display: 'block', marginBottom: '8px', color: 'var(--text-secondary)', fontSize: '0.95rem' }}>
              🏢 Empresa de Transporte (Opcional)
            </label>
            <input
              type="text"
              style={ORDER_INPUT_STYLE}
              placeholder="Ej. CAEX, DHL, Rápidos..."
              value={shippingOrder.shippingCompany || ''}
              onChange={(e) => onChangeField('shippingCompany', e.target.value)}
            />
          </div>

          <div>
            <label style={{ display: 'block', marginBottom: '8px', color: 'var(--text-secondary)', fontSize: '0.95rem' }}>
              #️⃣ Número de Guía (Tracking)
            </label>
            <input
              type="text"
              style={ORDER_INPUT_STYLE}
              placeholder="Ej. TRK-12345678"
              value={shippingOrder.trackingNumber || ''}
              onChange={(e) => onChangeField('trackingNumber', e.target.value)}
            />
          </div>

          <div>
            <label style={{ display: 'block', marginBottom: '8px', fontSize: '0.9rem', color: 'var(--text-secondary)' }}>
              Estado Actual
            </label>
            <select
              value={shippingOrder.status}
              onChange={(e) => onChangeField('status', e.target.value)}
              style={ORDER_INPUT_STYLE}
            >
              {currentStatus && !statusChoices.includes(currentStatus) && (
                <option disabled value={currentStatus}>{currentStatus} (histórico)</option>
              )}
              {statusChoices.map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
          </div>

          <div style={{ textAlign: 'right', marginTop: '8px', color: 'var(--text-secondary)' }}>
            Total Factura:{' '}
            <strong style={{ color: 'var(--success)' }}>
              L. {Number(shippingOrder.total).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </strong>
          </div>
        </div>

        <div
          className="modal-actions"
          style={{ padding: '16px 24px', borderTop: '1px solid var(--border-color)', background: 'var(--bg-tertiary)', flexShrink: 0, margin: 0, display: 'flex', gap: '16px' }}
        >
          <button
            className="btn-secondary"
            style={{ flex: 1, padding: '14px', fontSize: '1.05rem', justifyContent: 'center' }}
            onClick={onClose}
          >
            Cancelar
          </button>
          <button
            className="btn-primary"
            style={{ flex: 1, padding: '14px', fontSize: '1.05rem', justifyContent: 'center' }}
            disabled={savingOrder}
            onClick={onSave}
          >
            <Save size={20} style={{ marginRight: '8px' }} /> Guardar
          </button>
        </div>
      </div>
    </div>
  );
}
