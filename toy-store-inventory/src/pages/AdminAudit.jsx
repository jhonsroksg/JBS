import { useEffect, useState } from 'react';
import { adminAuditRepository } from '../services/db';
import './AdminAudit.css';

const entities = { product: 'Productos', order: 'Pedidos', user_role: 'Roles', order_status: 'Estados de pedidos', store_info: 'Configuración' };
const actions = {
  PRODUCT_CREATE: 'Producto creado', PRODUCT_UPDATE: 'Producto actualizado', PRODUCT_DELETE: 'Producto eliminado',
  PRICE_CHANGE: 'Cambio de precio', STOCK_ADJUSTMENT: 'Ajuste de inventario',
  ORDER_CREATE: 'Pedido creado', ORDER_CANCEL: 'Pedido cancelado', ORDER_UPDATE: 'Pedido actualizado',
  ORDER_ARCHIVE: 'Pedido archivado', ORDER_REACTIVATE: 'Pedido reactivado', ORDER_LOGISTICS_UPDATE: 'Cambio de envío',
  ORDER_STATUS_CHANGE: 'Cambio de estado', ROLE_CREATE: 'Rol creado', ROLE_CHANGE: 'Cambio de rol', ROLE_DELETE: 'Rol eliminado',
  ORDER_STATUS_CREATE: 'Estado creado', ORDER_STATUS_UPDATE: 'Estado actualizado', ORDER_STATUS_DELETE: 'Estado eliminado',
  SETTINGS_UPDATE: 'Cambio de configuración'
};
const dateFormat = new Intl.DateTimeFormat('es-HN', { timeZone: 'America/Tegucigalpa', dateStyle: 'medium', timeStyle: 'medium' });
const limit = 15;

export default function AdminAudit() {
  const [query, setQuery] = useState({ entityType: 'ALL', page: 0 });
  const [response, setResponse] = useState(null);
  useEffect(() => {
    let current = true;
    adminAuditRepository.getPage({ ...query, limit }).then(
      data => { if (current) setResponse({ query, data }); },
      () => { if (current) setResponse({ query, error: true }); }
    );
    return () => { current = false; };
  }, [query]);
  const result = response?.query === query ? response : null;
  const data = result?.data;
  return (
    <section className="audit-page">
      <h1>Auditoría</h1>
      <p>Actividad administrativa en hora de Honduras</p>
      <div className="audit-controls">
        <label>Área
          <select value={query.entityType} onChange={e => setQuery({ entityType: e.target.value, page: 0 })}>
            <option value="ALL">Todas las áreas</option>
            {Object.entries(entities).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        <button className="btn-secondary" onClick={() => setQuery({ ...query, page: 0 })}>Actualizar</button>
      </div>
      {!result && <p role="status">Consultando actividad…</p>}
      {result?.error && <p role="alert">No se pudo consultar la auditoría. Comprueba la conexión y la verificación en dos pasos.</p>}
      {data && <>
        <p role="status">{data.total ? `${data.total} registros · Página ${query.page + 1} de ${Math.ceil(data.total / limit)}` : 'Sin registros para esta área.'}</p>
        {data.rows.map(row => (
          <details key={row.id} className="glass-panel">
            <summary>
              <strong>{actions[row.action] || row.action}</strong> · {row.outcome === 'CONFIRMED' ? 'Confirmado' : 'Rechazado'}
              <time dateTime={row.occurred_at}>{dateFormat.format(new Date(row.occurred_at))}</time>
            </summary>
            <p>{entities[row.entity_type] || row.entity_type} · {row.entity_id}</p>
            <p>Responsable · {row.actor_role || 'Sin rol registrado'} · {row.actor_id || 'Sin identificador'}</p>
            {[['Antes', row.before_data], ['Después', row.after_data]].map(([label, value]) =>
              value && <div key={label}><strong>{label}</strong><pre>{JSON.stringify(value, null, 2)}</pre></div>)}
          </details>
        ))}
        <div className="audit-controls">
          <button className="btn-secondary" disabled={!query.page} onClick={() => setQuery({ ...query, page: query.page - 1 })}>Anterior</button>
          <button className="btn-secondary" disabled={(query.page + 1) * limit >= data.total} onClick={() => setQuery({ ...query, page: query.page + 1 })}>Siguiente</button>
        </div>
      </>}
    </section>
  );
}
