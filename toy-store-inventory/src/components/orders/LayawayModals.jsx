import React, { useState, useEffect } from 'react';
import { X, Edit, Save, Trash2 } from 'lucide-react';
import { ORDER_INPUT_STYLE } from '../../utils/orderHelpers';

export function LayawayDetailsModal({
  selectedLayaway,
  products,
  onClose,
  onAddLayawayItem,
  onUpdateLayawayItemQty,
  onRemoveLayawayItem,
}) {
  const [selectedProductId, setSelectedProductId] = useState('');

  useEffect(() => {
    if (!selectedLayaway) return;
    const handleEsc = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [selectedLayaway, onClose]);

  if (!selectedLayaway) return null;

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`Detalles de Apartado ${selectedLayaway.code}`}
      onClick={onClose}
      style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px', zIndex: 1000 }}
    >
      <div
        className="modal-content glass-panel"
        onClick={(e) => e.stopPropagation()}
        style={{ width: '100%', maxWidth: '800px', display: 'flex', flexDirection: 'column', padding: 0, overflow: 'hidden', maxHeight: '90vh' }}
      >
        <div className="modal-header" style={{ padding: '20px 24px 16px', borderBottom: '1px solid var(--border-color)', margin: 0, flexShrink: 0, background: 'var(--bg-tertiary)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h2 style={{ margin: 0 }}>Detalles de Apartado {selectedLayaway.code}</h2>
            <button className="btn-icon" onClick={onClose} aria-label="Cerrar apartado">
              <X />
            </button>
          </div>
          <p style={{ margin: '8px 0 0 0', color: 'var(--text-secondary)' }}>
            {selectedLayaway.event_name || 'Sin especificar'} -{' '}
            {selectedLayaway.event_date ? new Date(selectedLayaway.event_date).toLocaleDateString() : 'Fecha no especificada'}
          </p>
        </div>

        <div className="modal-form" style={{ display: 'flex', flexDirection: 'column', gap: '20px', overflowY: 'auto', flex: 1, padding: '24px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 250px), 1fr))', gap: '20px', background: 'rgba(255,255,255,0.02)', padding: '20px', borderRadius: '12px', border: '1px solid var(--border-color)' }}>
            <div>
              <label style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>Creador / Contacto</label>
              <div style={{ fontWeight: 'bold', fontSize: '1.05rem' }}>{selectedLayaway.customer_name}</div>
              <div style={{ fontSize: '0.9rem', color: 'var(--text-secondary)' }}>
                {selectedLayaway.customer_email} {selectedLayaway.customer_phone ? `| 📞 ${selectedLayaway.customer_phone}` : ''}
              </div>
            </div>
            <div>
              <label style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>Fecha de Creación</label>
              <div style={{ fontWeight: 'bold', fontSize: '1.05rem' }}>{new Date(selectedLayaway.created_at).toLocaleString()}</div>
            </div>
            <div>
              <label style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>Vencimiento</label>
              <div style={{ fontWeight: 'bold', fontSize: '1.05rem', color: selectedLayaway.status === 'cancelled' ? 'var(--danger)' : 'var(--text-primary)' }}>
                {new Date(selectedLayaway.expires_at).toLocaleString()}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: '12px', marginTop: '24px' }}>
            <h3 style={{ marginBottom: 0 }}>Lista de Artículos</h3>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center', maxWidth: '100%', flexWrap: 'wrap' }}>
              <select
                style={{ ...ORDER_INPUT_STYLE, padding: '8px', minWidth: 0, maxWidth: '100%' }}
                value={selectedProductId}
                onChange={(e) => setSelectedProductId(e.target.value)}
              >
                <option value="" disabled>Seleccionar producto para añadir...</option>
                {products
                  .filter((p) => !selectedLayaway.layaway_items?.find((i) => i.product_id === p.id))
                  .map((p) => (
                    <option key={p.id} value={p.id} disabled={p.stock <= 0}>
                      {p.name} - L. {Number(p.sellingPrice).toLocaleString('en-US', { minimumFractionDigits: 2 })}{' '}
                      {p.stock <= 0 ? '(Agotado)' : `(Stock: ${p.stock})`}
                    </option>
                  ))}
              </select>
              <button
                className="btn-primary"
                style={{ padding: '8px 16px' }}
                onClick={() => {
                  if (selectedProductId) {
                    onAddLayawayItem(selectedProductId);
                    setSelectedProductId('');
                  }
                }}
              >
                Añadir
              </button>
            </div>
          </div>

          <div style={{ border: '1px solid var(--border-color)', borderRadius: '12px', overflow: 'auto', maxHeight: '350px' }}>
            <table className="data-table" style={{ margin: 0 }}>
              <thead style={{ background: 'var(--bg-tertiary)' }}>
                <tr>
                  <th>Producto</th>
                  <th>Reservados</th>
                  <th>Comprados</th>
                  <th>Pendientes</th>
                  <th>Subtotal Reservado</th>
                  <th>Acciones</th>
                </tr>
              </thead>
              <tbody>
                {selectedLayaway.layaway_items && selectedLayaway.layaway_items.length > 0 ? (
                  selectedLayaway.layaway_items.map((item) => {
                    const price = Number(item.products?.sellingPrice || 0);
                    const pending = item.quantity_reserved - item.quantity_bought;
                    return (
                      <tr key={item.id}>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                            {item.products?.imageUrl && (
                              <img
                                src={item.products.imageUrl}
                                alt={item.products.name}
                                style={{ width: '40px', height: '40px', objectFit: 'cover', borderRadius: '6px' }}
                              />
                            )}
                            <div>
                              <div style={{ fontWeight: 600 }}>{item.products?.name || 'Producto'}</div>
                              <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                                SKU: {item.products?.sku || 'N/A'} | L. {price.toLocaleString('en-US', { minimumFractionDigits: 2 })} c/u
                              </div>
                            </div>
                          </div>
                        </td>
                        <td style={{ fontWeight: 'bold' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <button
                              className="btn-icon"
                              style={{ background: 'var(--bg-secondary)', width: '28px', height: '28px', padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px solid var(--border-color)' }}
                              onClick={() => onUpdateLayawayItemQty(item, -1)}
                              disabled={item.quantity_reserved <= item.quantity_bought}
                              title={item.quantity_reserved <= item.quantity_bought ? 'No puedes reservar menos de lo comprado' : 'Disminuir reserva'}
                            >
                              -
                            </button>
                            <span style={{ minWidth: '24px', textAlign: 'center' }}>{item.quantity_reserved}</span>
                            <button
                              className="btn-icon"
                              style={{ background: 'var(--bg-secondary)', width: '28px', height: '28px', padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px solid var(--border-color)' }}
                              onClick={() => onUpdateLayawayItemQty(item, 1)}
                              disabled={item.products?.stock <= 0}
                              title={item.products?.stock <= 0 ? 'Sin stock disponible' : 'Aumentar reserva'}
                            >
                              +
                            </button>
                          </div>
                        </td>
                        <td style={{ fontWeight: 'bold', color: item.quantity_bought > 0 ? 'var(--success)' : 'inherit' }}>
                          {item.quantity_bought}
                        </td>
                        <td style={{ fontWeight: 'bold', color: pending > 0 ? 'var(--warning)' : 'inherit' }}>{pending}</td>
                        <td style={{ fontWeight: 'bold' }}>
                          L. {(price * item.quantity_reserved).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                        </td>
                        <td>
                          <button
                            className="btn-icon danger"
                            onClick={() => onRemoveLayawayItem(item)}
                            disabled={item.quantity_bought > 0}
                            title={item.quantity_bought > 0 ? 'No puedes eliminar un artículo parcialmente comprado' : 'Eliminar artículo'}
                          >
                            <Trash2 size={18} />
                          </button>
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan="6" className="empty-state">No hay artículos en este apartado.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="modal-actions" style={{ padding: '16px 24px', borderTop: '1px solid var(--border-color)', background: 'var(--bg-tertiary)', flexShrink: 0, margin: 0, display: 'flex', gap: '16px' }}>
          <button className="btn-primary" style={{ flex: 1, padding: '14px', fontSize: '1.05rem', justifyContent: 'center' }} onClick={onClose}>
            Cerrar
          </button>
        </div>
      </div>
    </div>
  );
}

export function LayawayEditModal({ editedLayaway, setEditedLayaway, onClose, onSave }) {
  useEffect(() => {
    if (!editedLayaway) return;
    const handleEsc = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [editedLayaway, onClose]);

  if (!editedLayaway) return null;

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Editar Apartado"
      onClick={onClose}
      style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px', zIndex: 1000 }}
    >
      <div
        className="modal-content glass-panel"
        onClick={(e) => e.stopPropagation()}
        style={{ width: '100%', maxWidth: '500px', display: 'flex', flexDirection: 'column', padding: 0, overflow: 'hidden' }}
      >
        <div className="modal-header" style={{ padding: '20px 24px 16px', borderBottom: '1px solid var(--border-color)', margin: 0, flexShrink: 0, background: 'var(--bg-tertiary)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h2 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Edit size={24} style={{ color: 'var(--accent-primary)' }} /> Editar Apartado
            </h2>
            <button className="btn-icon" onClick={onClose} aria-label="Cerrar edición de apartado">
              <X />
            </button>
          </div>
        </div>

        <div className="modal-form" style={{ display: 'flex', flexDirection: 'column', gap: '20px', overflowY: 'auto', flex: 1, padding: '24px' }}>
          <div>
            <label style={{ display: 'block', marginBottom: '8px', color: 'var(--text-secondary)', fontSize: '0.95rem' }}>
              Ocasión / Nombre de la Fiesta
            </label>
            <input
              type="text"
              style={ORDER_INPUT_STYLE}
              value={editedLayaway.event_name || ''}
              onChange={(e) => setEditedLayaway({ ...editedLayaway, event_name: e.target.value })}
              placeholder="Ej. Baby Shower de María"
            />
          </div>
          <div>
            <label style={{ display: 'block', marginBottom: '8px', color: 'var(--text-secondary)', fontSize: '0.95rem' }}>
              Fecha del Evento
            </label>
            <input
              type="date"
              style={ORDER_INPUT_STYLE}
              value={editedLayaway.event_date || ''}
              onChange={(e) => setEditedLayaway({ ...editedLayaway, event_date: e.target.value })}
            />
          </div>
        </div>

        <div className="modal-actions" style={{ padding: '16px 24px', borderTop: '1px solid var(--border-color)', background: 'var(--bg-tertiary)', flexShrink: 0, margin: 0, display: 'flex', gap: '16px' }}>
          <button className="btn-secondary" style={{ flex: 1, padding: '14px', fontSize: '1.05rem', justifyContent: 'center' }} onClick={onClose}>
            Cancelar
          </button>
          <button className="btn-primary" style={{ flex: 1, padding: '14px', fontSize: '1.05rem', justifyContent: 'center' }} onClick={onSave}>
            <Save size={20} style={{ marginRight: '8px' }} /> Guardar Cambios
          </button>
        </div>
      </div>
    </div>
  );
}
