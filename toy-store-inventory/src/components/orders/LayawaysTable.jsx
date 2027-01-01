import React from 'react';
import { Eye, Edit, Trash2, XCircle } from 'lucide-react';

export function LayawaysTable({
  layaways,
  onOpenLayawayModal,
  onDeleteLayaway,
  onCancelLayaway,
}) {
  return (
    <div className="table-responsive">
      <table className="data-table">
        <thead>
          <tr>
            <th style={{ whiteSpace: 'nowrap' }}>Código</th>
            <th>Creador / Contacto</th>
            <th>Ocasión / Fecha</th>
            <th>Total Apartado</th>
            <th>Progreso</th>
            <th>Estado</th>
            <th>Acciones</th>
          </tr>
        </thead>
        <tbody>
          {layaways.map((layaway) => {
            let totalAmount = 0;
            let totalReserved = 0;
            let totalBought = 0;
            if (layaway.layaway_items) {
              layaway.layaway_items.forEach((i) => {
                const price = Number(i.products?.sellingPrice || 0);
                totalAmount += price * i.quantity_reserved;
                totalReserved += i.quantity_reserved;
                totalBought += i.quantity_bought;
              });
            }
            const progressPercent = totalReserved > 0 ? Math.round((totalBought / totalReserved) * 100) : 0;

            return (
              <tr key={layaway.id}>
                <td
                  data-label="Código"
                  className="text-secondary"
                  style={{ whiteSpace: 'nowrap', fontWeight: 'bold', color: 'var(--accent-primary)' }}
                >
                  {layaway.code}
                </td>
                <td data-label="Creador / Contacto" style={{ color: 'var(--text-primary)' }}>
                  <div style={{ fontWeight: 600 }}>{layaway.customer_name}</div>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '4px' }}>
                    {layaway.customer_email} {layaway.customer_phone ? `| 📞 ${layaway.customer_phone}` : ''}
                  </div>
                </td>
                <td data-label="Ocasión / Fecha">
                  <div style={{ fontWeight: 600 }}>{layaway.event_name || 'Sin especificar'}</div>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '4px' }}>
                    {layaway.event_date ? new Date(layaway.event_date).toLocaleDateString() : 'N/A'}
                  </div>
                </td>
                <td data-label="Total Apartado" className="highlight-price" style={{ whiteSpace: 'nowrap' }}>
                  L. {totalAmount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </td>
                <td data-label="Progreso">
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <div style={{ flex: 1, height: '8px', background: 'rgba(0,0,0,0.1)', borderRadius: '4px', overflow: 'hidden' }}>
                      <div
                        style={{
                          width: `${progressPercent}%`,
                          height: '100%',
                          background:
                            progressPercent === 100
                              ? 'var(--success)'
                              : progressPercent > 0
                              ? 'var(--accent-primary)'
                              : 'var(--text-secondary)',
                        }}
                      />
                    </div>
                    <span style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                      {totalBought}/{totalReserved}
                    </span>
                  </div>
                </td>
                <td data-label="Estado">
                  <span
                    className={`badge ${
                      layaway.status === 'Completado'
                        ? 'badge-success'
                        : layaway.status === 'cancelled'
                        ? 'badge-danger'
                        : 'badge-warning'
                    }`}
                  >
                    {layaway.status === 'active'
                      ? 'Activo'
                      : layaway.status === 'cancelled'
                      ? 'Cancelado'
                      : layaway.status || 'Activo'}
                  </span>
                </td>
                <td data-label="Acciones" className="actions-cell">
                  <button className="btn-icon" title="Ver Detalle" onClick={() => onOpenLayawayModal(layaway, false)}>
                    <Eye size={20} strokeWidth={2.5} />
                  </button>
                  <button
                    className="action-btn delete-btn"
                    title="Eliminar Apartado"
                    onClick={() => onDeleteLayaway(layaway.id, layaway.code)}
                    style={{
                      backgroundColor: '#fee2e2',
                      color: '#ef4444',
                      border: 'none',
                      borderRadius: '8px',
                      padding: '8px',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      marginLeft: '6px',
                    }}
                  >
                    <Trash2 size={18} />
                  </button>
                  {layaway.status !== 'cancelled' && (
                    <>
                      <button className="btn-icon" title="Editar" onClick={() => onOpenLayawayModal(layaway, true)}>
                        <Edit size={20} strokeWidth={2.5} />
                      </button>
                      <button className="btn-icon cancel-btn" title="Cancelar Apartado" onClick={() => onCancelLayaway(layaway)}>
                        <XCircle size={20} strokeWidth={2.5} />
                      </button>
                    </>
                  )}
                </td>
              </tr>
            );
          })}
          {layaways.length === 0 && (
            <tr>
              <td colSpan="7" className="empty-state">No hay apartados o listas de regalos registradas.</td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
