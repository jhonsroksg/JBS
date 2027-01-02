import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { db } from '../services/db';
import {
  buildCustomerDirectoryAnalytics,
  CUSTOMER_SEGMENTS,
  LOYALTY_BENEFITS_ENABLED,
} from '../utils/customerAnalytics';
import { formatCurrencyHNL, formatTegucigalpaDate } from '../utils/reportExporters';
import { Users, Edit, Trash2, Search, X, Save, History } from 'lucide-react';

const SEGMENT_LABELS = {
  [CUSTOMER_SEGMENTS.VIP]: 'VIP',
  [CUSTOMER_SEGMENTS.FREQUENT]: 'Frecuente',
  [CUSTOMER_SEGMENTS.NEW]: 'Nuevo',
  [CUSTOMER_SEGMENTS.INACTIVE]: 'Inactivo',
  [CUSTOMER_SEGMENTS.NO_CONFIRMED]: 'Sin compras confirmadas',
};

const Customers = () => {
  const [customers, setCustomers] = useState([]);
  const [orders, setOrders] = useState([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [segmentFilter, setSegmentFilter] = useState('ALL');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingCustomer, setEditingCustomer] = useState(null);
  const [historyCustomer, setHistoryCustomer] = useState(null);

  const loadData = useCallback(async () => {
    try {
      const [custData, ordData] = await Promise.all([
        db.getAll('customers'),
        db.getAll('orders').catch(() => []),
      ]);
      setCustomers(custData || []);
      setOrders(ordData || []);
    } catch (error) {
      console.error('[Customers] Error cargando directorio:', error?.message || 'Error desconocido');
    }
  }, []);

  useEffect(() => {
    let isMounted = true;
    const init = async () => {
      if (isMounted) {
        await loadData();
      }
    };
    init();
    return () => {
      isMounted = false;
    };
  }, [loadData]);

  const handleEdit = (customer) => {
    setEditingCustomer({ ...customer });
    setIsModalOpen(true);
  };

  const handleDelete = async (id) => {
    if (confirm('¿Estás seguro de que deseas eliminar este cliente? Se perderá de tu directorio.')) {
      await db.delete('customers', id);
      await loadData();
    }
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (!editingCustomer.name || !editingCustomer.name.trim()) {
      alert('El nombre del cliente es obligatorio');
      return;
    }
    try {
      await db.update('customers', editingCustomer.id, {
        name: editingCustomer.name.trim(),
        email: editingCustomer.email ? editingCustomer.email.trim() : null,
        phone: editingCustomer.phone ? editingCustomer.phone.trim() : null,
        address: editingCustomer.address ? editingCustomer.address.trim() : null
      });
      setIsModalOpen(false);
      setEditingCustomer(null);
      await loadData();
    } catch (error) {
      console.error('Error al guardar cliente:', error);
      alert('Error al actualizar el cliente.');
    }
  };

  const directoryAnalytics = useMemo(
    () => buildCustomerDirectoryAnalytics(customers, orders),
    [customers, orders]
  );

  const filteredCustomers = directoryAnalytics.customers.filter(customer => {
    if (segmentFilter !== 'ALL' && customer.segment !== segmentFilter) return false;
    const term = searchTerm.toLowerCase();
    return (
      (customer.name && customer.name.toLowerCase().includes(term)) ||
      (customer.email && customer.email.toLowerCase().includes(term)) ||
      (customer.phone && customer.phone.toLowerCase().includes(term))
    );
  });

  const inputStyle = {
    padding: '12px', borderRadius: '12px', border: '1px solid var(--border-color)',
    background: 'var(--bg-secondary)', color: 'var(--text-primary)', outline: 'none',
    fontFamily: 'inherit', width: '100%', boxSizing: 'border-box'
  };

  return (
    <div className="products-page">
      <div className="page-header" style={{ marginBottom: '24px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h1 style={{ fontSize: '2rem', marginBottom: '8px', color: 'var(--text-primary)' }}>Clientes</h1>
          <p style={{ color: 'var(--text-secondary)' }}>Directorio de clientes de la tienda.</p>
        </div>
      </div>

      <div className="glass-panel" style={{ padding: '24px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
          <span>
            Clientes registrados: <strong>{directoryAnalytics.customers.length}</strong> · Pedidos de invitados (sin fusionar): <strong>{directoryAnalytics.guestSummary.totalGuestOrders}</strong> ({directoryAnalytics.guestSummary.confirmedGuestOrders} confirmados · {formatCurrencyHNL(directoryAnalytics.guestSummary.confirmedGuestSpend)})
          </span>
          {!LOYALTY_BENEFITS_ENABLED && (
            <span className="badge badge-info">Fidelización: beneficios reales desactivados</span>
          )}
        </div>

        <div style={{ display: 'flex', gap: '12px', marginBottom: '24px', flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: '220px', position: 'relative' }}>
            <Search style={{ position: 'absolute', left: '16px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-secondary)' }} size={20} />
            <input
              type="text"
              placeholder="Buscar por nombre, correo electrónico o teléfono..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              style={{ ...inputStyle, paddingLeft: '48px' }}
            />
          </div>
          <select
            aria-label="Filtrar por segmento interno"
            value={segmentFilter}
            onChange={(e) => setSegmentFilter(e.target.value)}
            style={{ ...inputStyle, width: 'auto', minWidth: '200px' }}
          >
            <option value="ALL">Todos los segmentos</option>
            {Object.entries(SEGMENT_LABELS).map(([val, label]) => (
              <option key={val} value={val}>{label}</option>
            ))}
          </select>
        </div>

        <div className="table-responsive">
          <table className="data-table">
            <thead>
              <tr>
                <th><Users className="icon-sm" style={{ marginRight: '8px', verticalAlign: 'middle' }} /> Nombre</th>
                <th>Contacto &amp; Despacho</th>
                <th>Segmento</th>
                <th>Frecuencia / Última compra</th>
                <th>Gasto confirmado</th>
                <th style={{ textAlign: 'right' }}>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {filteredCustomers.map(customer => (
                <tr key={customer.id}>
                  <td data-label="Nombre" className="highlight-text" style={{ color: 'var(--text-primary)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                      <div style={{ width: 36, height: 36, fontSize: '1rem', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--accent-gradient)', color: 'white', borderRadius: '50%' }}>
                        {customer.name ? customer.name.charAt(0).toUpperCase() : '?'}
                      </div>
                      <div style={{ fontWeight: 600 }}>{customer.name}</div>
                    </div>
                  </td>
                  <td data-label="Contacto" className="text-secondary" style={{ fontSize: '0.9rem', lineHeight: '1.5' }}>
                    {customer.email && <div>✉️ {customer.email}</div>}
                    {customer.phone && <div style={{ marginTop: '4px' }}>📞 {customer.phone}</div>}
                    {customer.address && <div style={{ marginTop: '4px' }}>📍 {customer.address}</div>}
                    {!customer.email && !customer.phone && !customer.address && (
                      <span style={{ fontStyle: 'italic', opacity: 0.6 }}>Sin información de contacto</span>
                    )}
                  </td>
                  <td data-label="Segmento">
                    <span className="badge badge-info">{SEGMENT_LABELS[customer.segment] || customer.segment}</span>
                  </td>
                  <td data-label="Frecuencia" style={{ fontSize: '0.88rem' }}>
                    <div><strong>{customer.confirmedOrdersCount}</strong> confirmada(s)</div>
                    <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>Última: {customer.lastPurchaseLabel}</div>
                    {(customer.pendingOrdersCount > 0 || customer.cancelledOrdersCount > 0) && (
                      <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
                        {customer.pendingOrdersCount > 0 ? `⏳ ${customer.pendingOrdersCount} pend. ` : ''}
                        {customer.cancelledOrdersCount > 0 ? `✕ ${customer.cancelledOrdersCount} canc.` : ''}
                      </div>
                    )}
                  </td>
                  <td data-label="Gasto confirmado" style={{ fontWeight: 700 }}>
                    {formatCurrencyHNL(customer.confirmedSpend)}
                  </td>
                  <td data-label="Acciones" className="actions-cell">
                    <button className="btn-icon" title="Ver historial de compras" aria-label={`Ver historial de ${customer.name}`} onClick={() => setHistoryCustomer(customer)}><History size={18} /></button>
                    <button className="btn-icon" title="Editar cliente" aria-label={`Editar ${customer.name}`} onClick={() => handleEdit(customer)}><Edit size={18} /></button>
                    <button className="btn-icon danger" title="Eliminar cliente" aria-label={`Eliminar ${customer.name}`} onClick={() => handleDelete(customer.id)}><Trash2 size={18} /></button>
                  </td>
                </tr>
              ))}
              {filteredCustomers.length === 0 && (
                <tr>
                  <td colSpan="6" className="empty-state">
                    {searchTerm || segmentFilter !== 'ALL' ? 'No se encontraron clientes para los filtros seleccionados.' : 'No hay clientes registrados en el directorio.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {historyCustomer && (
        <div className="modal-overlay" onClick={() => setHistoryCustomer(null)}>
          <div className="modal-content glass-panel" onClick={e => e.stopPropagation()} style={{ maxWidth: '580px' }}>
            <div className="modal-header">
              <h2>Historial de {historyCustomer.name}</h2>
              <button className="btn-icon" aria-label="Cerrar historial" onClick={() => setHistoryCustomer(null)}><X /></button>
            </div>
            <div style={{ marginTop: '12px', display: 'flex', flexDirection: 'column', gap: '10px', fontSize: '0.88rem' }}>
              <div>
                Segmento: <strong>{SEGMENT_LABELS[historyCustomer.segment]}</strong> · Confirmadas: <strong>{historyCustomer.confirmedOrdersCount}</strong> · Gasto confirmado: <strong>{formatCurrencyHNL(historyCustomer.confirmedSpend)}</strong>
              </div>
              {historyCustomer.ordersHistory.length === 0 ? (
                <div className="empty-state">Este cliente no tiene pedidos vinculados por ID.</div>
              ) : (
                <div style={{ maxHeight: '300px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {historyCustomer.ordersHistory.map((ord) => (
                    <div key={ord.id} style={{ padding: '10px 12px', borderRadius: '8px', border: '1px solid var(--border-color)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <div>
                        <strong>{ord.order_id_custom || ord.id}</strong> · {formatTegucigalpaDate(ord.date)}
                        {ord.is_layaway_order ? ' · Apartado' : ''}
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <strong>{formatCurrencyHNL(ord.total)}</strong> · <span>{ord.status}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {isModalOpen && editingCustomer && (
        <div className="modal-overlay" onClick={() => setIsModalOpen(false)}>
          <div className="modal-content glass-panel" onClick={e => e.stopPropagation()} style={{ maxWidth: '500px' }}>
            <div className="modal-header">
              <h2>Editar Cliente</h2>
              <button className="btn-icon" onClick={() => setIsModalOpen(false)}><X /></button>
            </div>
            <form onSubmit={handleSave} className="modal-form" style={{ display: 'flex', flexDirection: 'column', gap: '20px', marginTop: '16px' }}>
              <div>
                <label style={{ display: 'block', marginBottom: '8px', fontWeight: 500, color: 'var(--text-secondary)' }}>Nombre Completo <span style={{ color: 'var(--accent-primary)' }}>*</span></label>
                <input type="text" value={editingCustomer.name || ''} onChange={e => setEditingCustomer({ ...editingCustomer, name: e.target.value })} style={inputStyle} placeholder="Ej. Juan Pérez" required />
              </div>
              <div>
                <label style={{ display: 'block', marginBottom: '8px', fontWeight: 500, color: 'var(--text-secondary)' }}>Correo Electrónico</label>
                <input type="email" value={editingCustomer.email || ''} onChange={e => setEditingCustomer({ ...editingCustomer, email: e.target.value })} style={inputStyle} placeholder="Ej. juan@correo.com" />
              </div>
              <div>
                <label style={{ display: 'block', marginBottom: '8px', fontWeight: 500, color: 'var(--text-secondary)' }}>Teléfono de Contacto</label>
                <input type="text" value={editingCustomer.phone || ''} onChange={e => setEditingCustomer({ ...editingCustomer, phone: e.target.value })} style={inputStyle} placeholder="Ej. 98927803" />
              </div>
              <div>
                <label style={{ display: 'block', marginBottom: '8px', fontWeight: 500, color: 'var(--text-secondary)' }}>Dirección de Despacho</label>
                <textarea value={editingCustomer.address || ''} onChange={e => setEditingCustomer({ ...editingCustomer, address: e.target.value })} style={{ ...inputStyle, resize: 'vertical', minHeight: '80px' }} placeholder="Ej. Res. Toledo, casa..." />
              </div>
              <div className="modal-actions" style={{ display: 'flex', gap: '12px', marginTop: '10px' }}>
                <button type="button" className="btn-secondary" style={{ flex: 1, justifyContent: 'center' }} onClick={() => setIsModalOpen(false)}>Cancelar</button>
                <button type="submit" className="btn-primary" style={{ flex: 1, justifyContent: 'center' }}><Save size={20} /> Guardar</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default Customers;
