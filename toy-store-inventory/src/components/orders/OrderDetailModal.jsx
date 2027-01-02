import React, { useEffect } from 'react';
import { X, Save, Edit, Trash2 } from 'lucide-react';
import {
  ORDER_INPUT_STYLE,
  calculateOrderTotals,
  calculateTotalItems,
  getAvailableOrderStatuses,
  getDeliveryCost,
  getDeliveryName,
} from '../../utils/orderHelpers';

export function OrderDetailModal({
  selectedOrder,
  editedOrder,
  setEditedOrder,
  isEditing,
  setIsEditing,
  savingOrder,
  logistics,
  setLogistics,
  products,
  productToAdd,
  setProductToAdd,
  deliveryMethods,
  paymentMethods,
  orderStatuses,
  onClose,
  onOpenEdit,
  onSaveOrder,
  onSaveLogistics,
  onPersistStatus,
  onAddItem,
  onItemQuantityChange,
  onRemoveItem,
  onDeliveryChange,
}) {
  const activeOrder = isEditing ? editedOrder : selectedOrder;
  useEffect(() => {
    if (!activeOrder) return;
    const handleEsc = (e) => {
      if (e.key === 'Escape' && !savingOrder) onClose?.();
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [activeOrder, savingOrder, onClose]);

  if (!activeOrder) return null;

  const statusChoices = getAvailableOrderStatuses(selectedOrder.status, orderStatuses);
  const fmtMoney = (n) =>
    Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const adminDiscPreview = calculateOrderTotals(
    activeOrder.items,
    activeOrder.deliveryMethodId,
    deliveryMethods,
    activeOrder.coupon,
    activeOrder.adminDiscountValue,
    activeOrder.adminDiscountType
  ).adminDiscountAmount;

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={isEditing ? 'Editar Pedido' : 'Detalles del Pedido'}
      onClick={onClose}
      style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px' }}
    >
      <div
        className="modal-content glass-panel order-detail"
        onClick={(e) => e.stopPropagation()}
        style={{ maxHeight: '90vh', width: '100%', maxWidth: '800px', display: 'flex', flexDirection: 'column', padding: 0, overflow: 'hidden' }}
      >
        <div className="modal-header" style={{ padding: '24px 24px 16px', borderBottom: '1px solid var(--border-color)', margin: 0, flexShrink: 0 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
            <h2 style={{ margin: 0, flex: 1 }}>
              {isEditing ? 'Editar Pedido' : 'Detalles del Pedido'}{' '}
              <span style={{ fontSize: '1rem', color: 'var(--text-secondary)' }}>
                #{activeOrder.order_id_custom || activeOrder.id.split('_')[2] || activeOrder.id}
              </span>
            </h2>
            <button className="btn-icon" onClick={onClose} style={{ marginLeft: '16px' }} aria-label="Cerrar detalles">
              <X />
            </button>
          </div>
        </div>

        <div className="modal-form" style={{ display: 'flex', flexDirection: 'column', gap: '24px', overflowY: 'auto', flex: 1, padding: '24px' }}>
          <div className="order-summary-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 250px), 1fr))', gap: '24px' }}>
            <div>
              <h4 style={{ marginBottom: '12px', color: 'var(--text-secondary)' }}>Cliente</h4>
              {isEditing ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  <input
                    style={ORDER_INPUT_STYLE}
                    placeholder="Nombre completo"
                    value={editedOrder.customerName || ''}
                    onChange={(e) => setEditedOrder({ ...editedOrder, customerName: e.target.value })}
                  />
                  <input
                    style={ORDER_INPUT_STYLE}
                    placeholder="Correo electrónico"
                    type="email"
                    value={editedOrder.customerEmail || ''}
                    onChange={(e) => setEditedOrder({ ...editedOrder, customerEmail: e.target.value })}
                  />
                  <input
                    style={ORDER_INPUT_STYLE}
                    placeholder="Teléfono (ej. 98927803)"
                    value={editedOrder.customerPhone || ''}
                    onChange={(e) => setEditedOrder({ ...editedOrder, customerPhone: e.target.value })}
                  />
                </div>
              ) : (
                <div style={{ background: 'rgba(0,0,0,0.1)', padding: '16px', borderRadius: '12px' }}>
                  <p style={{ margin: '0 0 8px 0', fontWeight: 600, fontSize: '1.1rem' }}>{selectedOrder.customerName}</p>
                  <p style={{ margin: '0 0 4px 0', fontSize: '0.95rem', color: 'var(--text-secondary)' }}>
                    ✉️ {selectedOrder.customerEmail || 'No especificado'}
                  </p>
                  <p style={{ margin: 0, fontSize: '0.95rem', color: 'var(--text-secondary)' }}>
                    📞 {selectedOrder.customerPhone || 'N/A'}
                  </p>
                </div>
              )}
            </div>

            <div>
              <h4 style={{ marginBottom: '12px', color: 'var(--text-secondary)' }}>Despacho</h4>
              {isEditing ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  <textarea
                    style={{ ...ORDER_INPUT_STYLE, resize: 'vertical' }}
                    placeholder="Dirección de envío completa"
                    rows="2"
                    value={editedOrder.customerAddress || ''}
                    onChange={(e) => setEditedOrder({ ...editedOrder, customerAddress: e.target.value })}
                  />
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 130px), 1fr))', gap: '12px' }}>
                    <div>
                      <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>🚚 Tipo de Envío</span>
                      <select
                        style={{ ...ORDER_INPUT_STYLE, marginTop: '4px' }}
                        value={editedOrder.deliveryMethodId || ''}
                        onChange={(e) => onDeliveryChange(e.target.value)}
                      >
                        <option value="">Seleccionar Envío</option>
                        {deliveryMethods.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name} (+L. {fmtMoney(m.cost)})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>💳 Método de Pago</span>
                      <select
                        style={{ ...ORDER_INPUT_STYLE, marginTop: '4px' }}
                        value={editedOrder.paymentMethod || ''}
                        onChange={(e) => setEditedOrder({ ...editedOrder, paymentMethod: e.target.value })}
                      >
                        <option value="">Seleccionar Pago</option>
                        {paymentMethods.map((m) => (
                          <option key={m.id} value={m.name}>{m.name}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              ) : (
                <div style={{ background: 'rgba(0,0,0,0.1)', padding: '16px', borderRadius: '12px' }}>
                  <p style={{ margin: '0 0 12px 0', fontSize: '0.95rem', lineHeight: '1.5', color: 'var(--text-primary)' }}>
                    📍 {selectedOrder.customerAddress || 'No especificada'}
                  </p>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 130px), 1fr))', gap: '8px', borderTop: '1px solid rgba(255,255,255,0.05)', paddingTop: '12px' }}>
                    {selectedOrder.deliveryMethodId && (
                      <div>
                        <span style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>🚚 ENVÍO:</span>
                        <span style={{ fontWeight: 500, fontSize: '0.9rem' }}>
                          {getDeliveryName(selectedOrder.deliveryMethodId, deliveryMethods)}
                        </span>
                      </div>
                    )}
                    {selectedOrder.paymentMethod && (
                      <div>
                        <span style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>💳 PAGO:</span>
                        <span style={{ fontWeight: 500, fontSize: '0.9rem' }}>{selectedOrder.paymentMethod}</span>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div style={{ borderTop: '1px solid var(--border-color)', paddingTop: '24px' }}>
            <h4 style={{ marginBottom: '16px', color: 'var(--text-secondary)' }}>Artículos de la Factura</h4>

            {isEditing && (
              <div style={{ display: 'flex', gap: '12px', marginBottom: '20px', background: 'var(--bg-tertiary)', padding: '16px', borderRadius: '12px', border: '1px solid var(--border-color)' }}>
                <select
                  style={{ ...ORDER_INPUT_STYLE, flex: 1 }}
                  value={productToAdd}
                  onChange={(e) => setProductToAdd(e.target.value)}
                >
                  <option value="">-- Buscar artículos en el catálogo --</option>
                  {products
                    .filter((p) => p.stock > 0)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} (L. {fmtMoney(p.sellingPrice)} - Stock: {p.stock})
                      </option>
                    ))}
                </select>
                <button className="btn-primary" type="button" onClick={onAddItem} style={{ padding: '0 24px' }}>
                  Añadir Artículo
                </button>
              </div>
            )}

            {(activeOrder.items || []).length > 0 ? (
              <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                {(activeOrder.items || []).map((item, idx) => {
                  const unitPrice = Number(item.product?.discountPrice || item.product?.sellingPrice || 0);
                  return (
                    <li
                      key={idx}
                      style={{ display: 'flex', gap: '16px', alignItems: 'center', padding: '12px 0', borderBottom: '1px solid rgba(255,255,255,0.05)' }}
                    >
                      <img
                        src={item.product?.imageUrl}
                        alt={item.product?.name}
                        style={{ width: '48px', height: '48px', borderRadius: '8px', objectFit: 'cover' }}
                      />
                      <div style={{ flex: 1 }}>
                        <div style={{ fontWeight: 500, fontSize: '1.05rem', marginBottom: '4px' }}>
                          {item.product?.name || 'Producto Desconocido'}
                        </div>
                        {isEditing ? (
                          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', background: 'rgba(0,0,0,0.2)', borderRadius: '6px', border: '1px solid var(--border-color)' }}>
                              <button
                                type="button"
                                className="btn-icon"
                                style={{ width: 30, height: 30, padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-primary)' }}
                                onClick={() => onItemQuantityChange(idx, item.quantity - 1)}
                              >
                                -
                              </button>
                              <span style={{ fontSize: '1rem', width: '30px', textAlign: 'center', fontWeight: 'bold' }}>
                                {item.quantity}
                              </span>
                              <button
                                type="button"
                                className="btn-icon"
                                style={{ width: 30, height: 30, padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-primary)' }}
                                onClick={() => onItemQuantityChange(idx, item.quantity + 1)}
                              >
                                +
                              </button>
                            </div>
                            <span style={{ fontSize: '0.95rem', color: 'var(--text-secondary)' }}>x L. {fmtMoney(unitPrice)}</span>
                          </div>
                        ) : (
                          <div style={{ fontSize: '0.95rem', color: 'var(--text-secondary)' }}>
                            Cant: <strong>{item.quantity}</strong> x L. {fmtMoney(unitPrice)}
                          </div>
                        )}
                      </div>
                      <div style={{ fontWeight: 700, fontSize: '1.1rem', color: 'var(--accent-primary)' }}>
                        L. {fmtMoney(unitPrice * item.quantity)}
                      </div>
                      {isEditing && (
                        <button
                          type="button"
                          className="btn-icon danger"
                          style={{ marginLeft: '8px', background: 'rgba(231,76,60,0.1)' }}
                          onClick={() => onRemoveItem(idx)}
                          aria-label="Eliminar artículo"
                        >
                          <Trash2 size={20} />
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div style={{ padding: '32px', textAlign: 'center', background: 'var(--bg-tertiary)', borderRadius: '12px' }}>
                <p style={{ fontStyle: 'italic', color: 'var(--text-secondary)', margin: 0 }}>
                  El pedido no contiene artículos en este momento.
                </p>
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginTop: '24px', background: 'var(--bg-tertiary)', padding: '20px', borderRadius: '12px', border: '1px solid var(--border-color)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-secondary)', fontSize: '1.05rem' }}>
                <span>Subtotal Artículos</span>
                <span style={{ fontWeight: 500 }}>L. {fmtMoney(calculateTotalItems(activeOrder.items))}</span>
              </div>
              {activeOrder.coupon && (
                <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--danger)', fontSize: '1.05rem' }}>
                  <span>Cupón ({activeOrder.coupon.code})</span>
                  <span style={{ fontWeight: 500 }}>- L. {fmtMoney(activeOrder.discountAmount || 0)}</span>
                </div>
              )}

              {isEditing ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', padding: '15px', background: 'rgba(255,255,255,0.05)', borderRadius: '8px', border: '1px dashed var(--border-color)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: '0.95rem', fontWeight: 600 }}>Descuento Admin</span>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                      <input
                        type="number"
                        step="0.01"
                        value={editedOrder.adminDiscountValue || 0}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          const calc = calculateOrderTotals(
                            editedOrder.items,
                            editedOrder.deliveryMethodId,
                            deliveryMethods,
                            editedOrder.coupon,
                            val,
                            editedOrder.adminDiscountType
                          );
                          setEditedOrder({ ...editedOrder, adminDiscountValue: val, adminDiscountAmount: calc.adminDiscountAmount, total: calc.total });
                        }}
                        style={{ ...ORDER_INPUT_STYLE, width: '80px', padding: '6px 8px' }}
                      />
                      <div style={{ display: 'flex', background: 'rgba(0,0,0,0.2)', borderRadius: '6px', overflow: 'hidden', border: '1px solid var(--border-color)' }}>
                        <button
                          type="button"
                          onClick={() => {
                            const calc = calculateOrderTotals(
                              editedOrder.items,
                              editedOrder.deliveryMethodId,
                              deliveryMethods,
                              editedOrder.coupon,
                              editedOrder.adminDiscountValue,
                              'fixed'
                            );
                            setEditedOrder({ ...editedOrder, adminDiscountType: 'fixed', adminDiscountAmount: calc.adminDiscountAmount, total: calc.total });
                          }}
                          style={{ padding: '6px 12px', border: 'none', background: editedOrder.adminDiscountType === 'fixed' ? 'var(--accent-primary)' : 'transparent', color: 'white', cursor: 'pointer', fontSize: '0.85rem' }}
                        >
                          L.
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const calc = calculateOrderTotals(
                              editedOrder.items,
                              editedOrder.deliveryMethodId,
                              deliveryMethods,
                              editedOrder.coupon,
                              editedOrder.adminDiscountValue,
                              'percentage'
                            );
                            setEditedOrder({ ...editedOrder, adminDiscountType: 'percentage', adminDiscountAmount: calc.adminDiscountAmount, total: calc.total });
                          }}
                          style={{ padding: '6px 12px', border: 'none', background: editedOrder.adminDiscountType === 'percentage' ? 'var(--accent-primary)' : 'transparent', color: 'white', cursor: 'pointer', fontSize: '0.85rem' }}
                        >
                          %
                        </button>
                      </div>
                    </div>
                  </div>
                  {editedOrder.adminDiscountValue > 0 && (
                    <div style={{ textAlign: 'right', color: 'var(--danger)', fontSize: '0.9rem', fontWeight: 600 }}>
                      - L. {fmtMoney(adminDiscPreview)}
                    </div>
                  )}
                </div>
              ) : (
                selectedOrder.adminDiscountValue > 0 && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--danger)', fontSize: '1.05rem' }}>
                    <span>Descuento Especial {selectedOrder.adminDiscountType === 'percentage' ? `(${selectedOrder.adminDiscountValue}%)` : ''}</span>
                    <span style={{ fontWeight: 500 }}>- L. {fmtMoney(adminDiscPreview)}</span>
                  </div>
                )
              )}

              {activeOrder.deliveryMethodId && (
                <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--accent-primary)', fontSize: '1.05rem' }}>
                  <span>Costo de Envío ({getDeliveryName(activeOrder.deliveryMethodId, deliveryMethods)})</span>
                  <span style={{ fontWeight: 500 }}>L. {fmtMoney(getDeliveryCost(activeOrder.deliveryMethodId, deliveryMethods))}</span>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderTop: '1px solid rgba(255,255,255,0.1)', paddingTop: '16px', marginTop: '4px' }}>
                <span style={{ fontSize: '1.3rem', fontWeight: 'bold' }}>Total Facturado</span>
                <span style={{ color: 'var(--success)', fontSize: '1.6rem', fontWeight: 'bold' }}>L. {fmtMoney(activeOrder.total)}</span>
              </div>
            </div>
          </div>

          <div style={{ borderTop: '1px solid var(--border-color)', paddingTop: '24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))', gap: '24px' }}>
              <div>
                <h4 style={{ marginBottom: '12px', color: 'var(--text-secondary)' }}>Estado Final</h4>
                <select
                  value={activeOrder.status}
                  onChange={(e) => {
                    if (isEditing) {
                      setEditedOrder({ ...editedOrder, status: e.target.value });
                    } else {
                      onPersistStatus(selectedOrder, { status: e.target.value });
                    }
                  }}
                  style={{ ...ORDER_INPUT_STYLE, fontWeight: 'bold', fontSize: '1.05rem', background: 'rgba(0,0,0,0.3)' }}
                  disabled={savingOrder || selectedOrder.isDeleted || Boolean(logistics)}
                >
                  {selectedOrder.status && !statusChoices.includes(selectedOrder.status) && (
                    <option disabled value={selectedOrder.status}>{selectedOrder.status} (histórico)</option>
                  )}
                  {statusChoices.map((name) => (
                    <option key={name} value={name}>{name}</option>
                  ))}
                </select>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 250px), 1fr))', gap: '12px' }}>
                  <div>
                    <h4 style={{ marginBottom: '8px', color: 'var(--text-secondary)' }}>Empresa de Logística Extra</h4>
                    <input
                      type="text"
                      style={ORDER_INPUT_STYLE}
                      placeholder="Ej. CAEX, DHL, Rápidos..."
                      value={(isEditing ? editedOrder.shippingCompany : logistics?.shippingCompany ?? selectedOrder.shippingCompany) || ''}
                      onChange={(e) => {
                        if (isEditing) {
                          setEditedOrder({ ...editedOrder, shippingCompany: e.target.value });
                        } else {
                          setLogistics({ ...logistics, shippingCompany: e.target.value });
                        }
                      }}
                      disabled={savingOrder || selectedOrder.isDeleted}
                    />
                  </div>
                  <div>
                    <h4 style={{ marginBottom: '8px', color: 'var(--text-secondary)' }}>Tracking ID</h4>
                    <input
                      type="text"
                      style={ORDER_INPUT_STYLE}
                      placeholder="Ej. TRK-12345678"
                      value={(isEditing ? editedOrder.trackingNumber : logistics?.trackingNumber ?? selectedOrder.trackingNumber) || ''}
                      onChange={(e) => {
                        if (isEditing) {
                          setEditedOrder({ ...editedOrder, trackingNumber: e.target.value });
                        } else {
                          setLogistics({ ...logistics, trackingNumber: e.target.value });
                        }
                      }}
                      disabled={savingOrder || selectedOrder.isDeleted}
                    />
                  </div>
                </div>
                {!isEditing && logistics && (
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button className="btn-primary" disabled={savingOrder} onClick={onSaveLogistics}>
                      Guardar logística
                    </button>
                    <button className="btn-secondary" disabled={savingOrder} onClick={() => setLogistics(null)}>
                      Descartar
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        <div className="modal-actions" style={{ padding: '16px 24px', borderTop: '1px solid var(--border-color)', background: 'var(--bg-tertiary)', flexShrink: 0, margin: 0, display: 'flex', gap: '16px' }}>
          {isEditing ? (
            <>
              <button className="btn-secondary" style={{ flex: 1, padding: '14px', fontSize: '1.05rem', justifyContent: 'center' }} onClick={() => setIsEditing(false)}>
                Cancelar Edición
              </button>
              <button className="btn-primary" style={{ flex: 1, padding: '14px', fontSize: '1.05rem', justifyContent: 'center' }} disabled={savingOrder} onClick={onSaveOrder}>
                <Save size={20} style={{ marginRight: '8px' }} /> Guardar Transacción
              </button>
            </>
          ) : (
            <>
              <button className="btn-primary" style={{ flex: 1, padding: '14px', fontSize: '1.05rem', justifyContent: 'center' }} onClick={onClose}>
                Cerrar Detalles
              </button>
              {!selectedOrder.isDeleted && (
                <button
                  className="btn-secondary"
                  style={{ padding: '14px 24px', fontSize: '1.05rem', justifyContent: 'center' }}
                  disabled={savingOrder || Boolean(logistics)}
                  onClick={() => onOpenEdit(selectedOrder)}
                >
                  <Edit size={20} style={{ marginRight: '8px' }} /> Editar Factura
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
