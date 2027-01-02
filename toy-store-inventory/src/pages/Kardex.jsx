import { scheduleLoad } from '../utils/scheduleLoad';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { ClipboardList, Download, RefreshCw, CheckCircle, AlertTriangle, Scissors } from 'lucide-react';
import { kardexRepository, productRepository } from '../services/db';
import { buildReplenishmentReport, ALERT_LEVELS } from '../utils/inventoryReplenishment';
import { useToast } from '../hooks/useToast';
import LoadingSpinner from '../components/LoadingSpinner';
import './Kardex.css';

const MOVEMENT_TYPES = [
  { value: 'ALL', label: 'Todos los tipos' },
  { value: 'SALDO_INICIAL', label: 'Saldo inicial' },
  { value: 'VENTA', label: 'Venta' },
  { value: 'EDICION_PEDIDO', label: 'Edición de pedido' },
  { value: 'CANCELACION_PEDIDO', label: 'Cancelación de pedido' },
  { value: 'REACTIVACION_PEDIDO', label: 'Reactivación de pedido' },
  { value: 'RESERVA_APARTADO', label: 'Reserva de apartado' },
  { value: 'LIBERACION_APARTADO', label: 'Liberación de apartado' },
  { value: 'VENCIMIENTO_APARTADO', label: 'Vencimiento de apartado' },
  { value: 'AJUSTE_MANUAL', label: 'Ajuste manual' },
  { value: 'IMPORTACION_EXCEL', label: 'Importación Excel' },
  { value: 'BAJA_PRODUCTO', label: 'Baja de producto' }
];

const ACTOR_LABELS = {
  public: 'Público',
  admin: 'Admin',
  system: 'Sistema'
};

function toLocalRangeIso(dateStr, endOfDay = false) {
  if (!dateStr) return null;
  const suffix = endOfDay ? 'T23:59:59.999' : 'T00:00:00.000';
  const d = new Date(`${dateStr}${suffix}`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

const Kardex = () => {
  const { showToast } = useToast();
  const [activeTab, setActiveTab] = useState('movements'); // 'movements' | 'reconciliation' | 'replenishment'
  const [repPeriodDays, setRepPeriodDays] = useState(30);
  const [repLeadTimeDays, setRepLeadTimeDays] = useState('7');
  const [repSafetyDays, setRepSafetyDays] = useState('3');
  const [repAlertFilter, setRepAlertFilter] = useState('ALL');
  const [catalogProducts, setCatalogProducts] = useState([]);
  const [periodKardexRows, setPeriodKardexRows] = useState([]);
  const [skuFilter, setSkuFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [referenceFilter, setReferenceFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(0);
  const pageSize = 25;

  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [creatingCutoff, setCreatingCutoff] = useState(false);

  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [summary, setSummary] = useState({
    openingBalance: 0,
    totalIn: 0,
    totalOut: 0,
    closingBalance: 0
  });
  const [reconciliation, setReconciliation] = useState([]);

  const loadKardex = useCallback(async () => {
    setLoading(true);
    try {
      const periodFromIso = new Date(Date.now() - repPeriodDays * 86400000).toISOString();
      const [pageData, reconData, prodsData, periodData] = await Promise.all([
        kardexRepository.getPage({
          sku: skuFilter,
          type: typeFilter,
          reference: referenceFilter,
          dateFrom: toLocalRangeIso(dateFrom, false),
          dateTo: toLocalRangeIso(dateTo, true),
          page,
          limit: pageSize
        }),
        kardexRepository.getReconciliation(skuFilter),
        productRepository.getAll().catch(() => []),
        kardexRepository.getPage({
          dateFrom: periodFromIso,
          page: 0,
          limit: 5000
        }).catch(() => ({ rows: [] }))
      ]);
      setRows(pageData.rows || []);
      setTotal(Number(pageData.total || 0));
      setSummary(pageData.summary || { openingBalance: 0, totalIn: 0, totalOut: 0, closingBalance: 0 });
      setReconciliation(reconData || []);
      setCatalogProducts(prodsData || []);
      setPeriodKardexRows(periodData.rows || []);
    } catch (err) {
      console.error('Error cargando Kardex:', err);
      showToast(err.message || 'No se pudo cargar el Kardex de inventario.', 'error');
    } finally {
      setLoading(false);
    }
  }, [skuFilter, typeFilter, referenceFilter, dateFrom, dateTo, page, repPeriodDays, showToast]);

  const replenishmentReport = useMemo(
    () =>
      buildReplenishmentReport(catalogProducts, periodKardexRows, {
        periodDays: repPeriodDays,
        leadTimeDays: repLeadTimeDays === '' ? null : Number(repLeadTimeDays),
        safetyDays: repSafetyDays === '' ? null : Number(repSafetyDays),
      }),
    [catalogProducts, periodKardexRows, repPeriodDays, repLeadTimeDays, repSafetyDays]
  );

  const filteredReplenishmentRows = useMemo(() => {
    const skuTerm = skuFilter.trim().toLowerCase();
    return replenishmentReport.rows.filter((r) => {
      if (repAlertFilter !== 'ALL' && r.alertLevel !== repAlertFilter) return false;
      if (skuTerm && !r.sku.toLowerCase().includes(skuTerm) && !r.name.toLowerCase().includes(skuTerm)) return false;
      return true;
    });
  }, [replenishmentReport, repAlertFilter, skuFilter]);

  useEffect(() => {
    return scheduleLoad(loadKardex);
  }, [loadKardex]);

  const handleFilterChange = (setter) => (e) => {
    setter(e.target.value);
    setPage(0);
  };

  const handleClearFilters = () => {
    setSkuFilter('');
    setTypeFilter('ALL');
    setReferenceFilter('');
    setDateFrom('');
    setDateTo('');
    setPage(0);
  };

  const handleExportExcel = async () => {
    setExporting(true);
    try {
      const fullFiltered = await kardexRepository.getPage({
        sku: skuFilter,
        type: typeFilter,
        reference: referenceFilter,
        dateFrom: toLocalRangeIso(dateFrom, false),
        dateTo: toLocalRangeIso(dateTo, true),
        page: 0,
        limit: 5000
      });
      const XLSX = await import('xlsx');
      const exportRows = (fullFiltered.rows || []).map((r) => ({
        'ID Movimiento': r.id,
        'Fecha Servidor': new Date(r.created_at).toLocaleString('es-HN'),
        'SKU': r.sku,
        'Producto': r.product_name,
        'Tipo': r.movement_type,
        'Saldo Anterior': r.previous_stock,
        'Cantidad': r.quantity_delta,
        'Saldo Posterior': r.new_stock,
        'Motivo': r.reason,
        'Tipo Referencia': r.reference_type || '',
        'Referencia': r.reference_id || '',
        'Origen': ACTOR_LABELS[r.actor_scope] || r.actor_scope
      }));

      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.json_to_sheet(exportRows);
      XLSX.utils.book_append_sheet(wb, ws, 'Kardex');

      if (reconciliation.length > 0) {
        const reconRows = reconciliation.map((item) => ({
          'SKU': item.sku,
          'Producto': item.product_name,
          'Saldo Inicial': item.opening_stock,
          'Suma Deltas': item.sum_deltas,
          'Saldo Final Kardex': item.kardex_final_stock,
          'Stock Actual': item.actual_stock,
          'Conciliado': item.is_reconciled ? 'SI' : 'NO'
        }));
        const wsRecon = XLSX.utils.json_to_sheet(reconRows);
        XLSX.utils.book_append_sheet(wb, wsRecon, 'Conciliacion');
      }

      XLSX.writeFile(wb, `Kardex_Inventario_${new Date().toISOString().split('T')[0]}.xlsx`);
      showToast('Kardex exportado exitosamente', 'success');
    } catch (err) {
      console.error('Error exportando Kardex:', err);
      showToast(err.message || 'Error al exportar Kardex a Excel', 'error');
    } finally {
      setExporting(false);
    }
  };

  const handleCreateCutoff = async () => {
    setCreatingCutoff(true);
    try {
      const cutoffs = await kardexRepository.createCutoff(null);
      const reconciledCount = cutoffs.filter((c) => c.is_reconciled).length;
      showToast(`Corte verificable generado: ${reconciledCount}/${cutoffs.length} SKUs conciliados.`, 'success');
    } catch (err) {
      console.error('Error generando corte:', err);
      showToast(err.message || 'No se pudo generar el corte.', 'error');
    } finally {
      setCreatingCutoff(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="kardex-page">
      <div className="kardex-header">
        <h1>
          <ClipboardList size={24} aria-hidden="true" /> Kardex de Inventario
        </h1>
        <div className="kardex-header-actions">
          <button
            type="button"
            className="btn-secondary"
            onClick={loadKardex}
            disabled={loading}
          >
            <RefreshCw size={16} aria-hidden="true" /> Actualizar
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={handleCreateCutoff}
            disabled={creatingCutoff}
          >
            <Scissors size={16} aria-hidden="true" /> {creatingCutoff ? 'Generando...' : 'Generar Corte'}
          </button>
          <button
            type="button"
            className="btn-primary"
            onClick={handleExportExcel}
            disabled={exporting}
          >
            <Download size={16} aria-hidden="true" /> {exporting ? 'Exportando...' : 'Exportar Excel'}
          </button>
        </div>
      </div>

      <div className="kardex-summary-grid">
        <div className="kardex-kpi-card">
          <span className="kardex-kpi-label">Saldo Inicial (Filtro)</span>
          <span className="kardex-kpi-value">{summary.openingBalance}</span>
        </div>
        <div className="kardex-kpi-card">
          <span className="kardex-kpi-label">Entradas (+)</span>
          <span className="kardex-kpi-value in">+{summary.totalIn}</span>
        </div>
        <div className="kardex-kpi-card">
          <span className="kardex-kpi-label">Salidas (−)</span>
          <span className="kardex-kpi-value out">−{summary.totalOut}</span>
        </div>
        <div className="kardex-kpi-card">
          <span className="kardex-kpi-label">Saldo Final (Filtro)</span>
          <span className="kardex-kpi-value">{summary.closingBalance}</span>
        </div>
      </div>

      <div className="kardex-filters glass-panel">
        <div className="kardex-filter-group">
          <label htmlFor="kardex-sku">SKU o Producto</label>
          <input
            id="kardex-sku"
            type="text"
            value={skuFilter}
            onChange={handleFilterChange(setSkuFilter)}
            placeholder="Buscar por SKU o nombre..."
          />
        </div>
        <div className="kardex-filter-group">
          <label htmlFor="kardex-type">Tipo de Movimiento</label>
          <select id="kardex-type" value={typeFilter} onChange={handleFilterChange(setTypeFilter)}>
            {MOVEMENT_TYPES.map((t) => (
              <option key={t.value} value={t.value}>{t.label}</option>
            ))}
          </select>
        </div>
        <div className="kardex-filter-group">
          <label htmlFor="kardex-ref">Referencia o Motivo</label>
          <input
            id="kardex-ref"
            type="text"
            value={referenceFilter}
            onChange={handleFilterChange(setReferenceFilter)}
            placeholder="ID pedido, apartado, motivo..."
          />
        </div>
        <div className="kardex-filter-group">
          <label htmlFor="kardex-from">Desde (Fecha local)</label>
          <input id="kardex-from" type="date" value={dateFrom} onChange={handleFilterChange(setDateFrom)} />
        </div>
        <div className="kardex-filter-group">
          <label htmlFor="kardex-to">Hasta (Fecha local)</label>
          <input id="kardex-to" type="date" value={dateTo} onChange={handleFilterChange(setDateTo)} />
        </div>
        <div className="kardex-filter-group" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn-secondary" onClick={handleClearFilters}>
            Limpiar filtros
          </button>
        </div>
      </div>

      <div className="kardex-tabs">
        <button
          type="button"
          className={`kardex-tab-btn ${activeTab === 'movements' ? 'active' : ''}`}
          onClick={() => setActiveTab('movements')}
        >
          Movimientos ({total})
        </button>
        <button
          type="button"
          className={`kardex-tab-btn ${activeTab === 'reconciliation' ? 'active' : ''}`}
          onClick={() => setActiveTab('reconciliation')}
        >
          Conciliación por SKU ({reconciliation.length})
        </button>
        <button
          type="button"
          className={`kardex-tab-btn ${activeTab === 'replenishment' ? 'active' : ''}`}
          onClick={() => setActiveTab('replenishment')}
        >
          Alertas y Reposición ({replenishmentReport.summary.outOfStockCount + replenishmentReport.summary.belowMinCount + replenishmentReport.summary.stockoutRiskCount})
        </button>
      </div>

      {loading ? (
        <LoadingSpinner />
      ) : activeTab === 'movements' ? (
        <>
          <div className="kardex-table-wrapper glass-panel kardex-table-desktop">
            <table className="kardex-table">
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>SKU</th>
                  <th>Producto</th>
                  <th>Tipo</th>
                  <th>Anterior</th>
                  <th>Delta</th>
                  <th>Posterior</th>
                  <th>Motivo</th>
                  <th>Referencia</th>
                  <th>Origen</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan="10" className="empty-state">No hay movimientos para los filtros seleccionados.</td>
                  </tr>
                ) : (
                  rows.map((r) => (
                    <tr key={r.id}>
                      <td>{new Date(r.created_at).toLocaleString('es-HN')}</td>
                      <td><strong>{r.sku}</strong></td>
                      <td>{r.product_name}</td>
                      <td><span className="kardex-badge">{r.movement_type}</span></td>
                      <td>{r.previous_stock}</td>
                      <td className={r.quantity_delta >= 0 ? 'kardex-delta-pos' : 'kardex-delta-neg'}>
                        {r.quantity_delta > 0 ? `+${r.quantity_delta}` : r.quantity_delta}
                      </td>
                      <td><strong>{r.new_stock}</strong></td>
                      <td className="kardex-reason-cell">{r.reason}</td>
                      <td>{r.reference_id || '—'}</td>
                      <td>{ACTOR_LABELS[r.actor_scope] || r.actor_scope}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="kardex-mobile-cards">
            {rows.length === 0 ? (
              <div className="kardex-mobile-card">No hay movimientos para los filtros seleccionados.</div>
            ) : (
              rows.map((r) => (
                <div key={r.id} className="kardex-mobile-card">
                  <div className="kardex-mobile-row">
                    <strong>{r.sku}</strong>
                    <span className="kardex-badge">{r.movement_type}</span>
                  </div>
                  <div>{r.product_name}</div>
                  <div className="kardex-mobile-row">
                    <span>Ant: {r.previous_stock} → Post: <strong>{r.new_stock}</strong></span>
                    <span className={r.quantity_delta >= 0 ? 'kardex-delta-pos' : 'kardex-delta-neg'}>
                      {r.quantity_delta > 0 ? `+${r.quantity_delta}` : r.quantity_delta}
                    </span>
                  </div>
                  <div>{r.reason}</div>
                  <div className="kardex-mobile-row" style={{ color: 'var(--text-secondary)', fontSize: '0.78rem' }}>
                    <span>{new Date(r.created_at).toLocaleString('es-HN')}</span>
                    <span>{ACTOR_LABELS[r.actor_scope] || r.actor_scope}</span>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="kardex-pagination glass-panel">
            <span>Página {page + 1} de {totalPages} ({total} movimientos)</span>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button
                type="button"
                className="btn-secondary"
                disabled={page === 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
              >
                Anterior
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={page + 1 >= totalPages}
                onClick={() => setPage((p) => p + 1)}
              >
                Siguiente
              </button>
            </div>
          </div>
        </>
      ) : activeTab === 'reconciliation' ? (
        <div className="kardex-table-wrapper glass-panel">
          <table className="kardex-table">
            <thead>
              <tr>
                <th>SKU</th>
                <th>Producto</th>
                <th>Saldo Inicial</th>
                <th>Suma Deltas</th>
                <th>Saldo Final Kardex</th>
                <th>Stock Actual</th>
                <th>Estado</th>
              </tr>
            </thead>
            <tbody>
              {reconciliation.length === 0 ? (
                <tr>
                  <td colSpan="7" className="empty-state">No hay productos para conciliar.</td>
                </tr>
              ) : (
                reconciliation.map((item) => (
                  <tr key={item.product_id}>
                    <td><strong>{item.sku}</strong></td>
                    <td>{item.product_name}</td>
                    <td>{item.opening_stock}</td>
                    <td>{item.sum_deltas > 0 ? `+${item.sum_deltas}` : item.sum_deltas}</td>
                    <td><strong>{item.kardex_final_stock}</strong></td>
                    <td><strong>{item.actual_stock}</strong></td>
                    <td>
                      {item.is_reconciled ? (
                        <span style={{ color: '#10b981', display: 'inline-flex', alignItems: 'center', gap: '4px', fontWeight: 600 }}>
                          <CheckCircle size={15} aria-hidden="true" /> Conciliado
                        </span>
                      ) : (
                        <span style={{ color: '#ef4444', display: 'inline-flex', alignItems: 'center', gap: '4px', fontWeight: 600 }}>
                          <AlertTriangle size={15} aria-hidden="true" /> Descuadre
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div className="kardex-filters glass-panel">
            <div className="kardex-filter-group">
              <label htmlFor="rep-period">Período de rotación</label>
              <select id="rep-period" value={repPeriodDays} onChange={(e) => setRepPeriodDays(Number(e.target.value))}>
                <option value={30}>Últimos 30 días</option>
                <option value={60}>Últimos 60 días</option>
                <option value={90}>Últimos 90 días</option>
              </select>
            </div>
            <div className="kardex-filter-group">
              <label htmlFor="rep-lead">Plazo entrega (días)</label>
              <input
                id="rep-lead"
                type="number"
                min="0"
                max="180"
                value={repLeadTimeDays}
                onChange={(e) => setRepLeadTimeDays(e.target.value)}
                placeholder="Ej. 7"
              />
            </div>
            <div className="kardex-filter-group">
              <label htmlFor="rep-safety">Seguridad (días)</label>
              <input
                id="rep-safety"
                type="number"
                min="0"
                max="90"
                value={repSafetyDays}
                onChange={(e) => setRepSafetyDays(e.target.value)}
                placeholder="Ej. 3"
              />
            </div>
            <div className="kardex-filter-group">
              <label htmlFor="rep-alert">Nivel de alerta</label>
              <select id="rep-alert" value={repAlertFilter} onChange={(e) => setRepAlertFilter(e.target.value)}>
                <option value="ALL">Todas ({replenishmentReport.summary.totalProducts})</option>
                <option value={ALERT_LEVELS.OUT_OF_STOCK}>Agotado ({replenishmentReport.summary.outOfStockCount})</option>
                <option value={ALERT_LEVELS.BELOW_MIN}>Bajo mínimo ({replenishmentReport.summary.belowMinCount})</option>
                <option value={ALERT_LEVELS.STOCKOUT_RISK}>Riesgo quiebre ({replenishmentReport.summary.stockoutRiskCount})</option>
                <option value={ALERT_LEVELS.OK}>OK</option>
              </select>
            </div>
          </div>

          <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', padding: '0 4px' }}>
            Recomendación informativa únicamente: no genera compras ni altera existencias. El stock mostrado ya descuenta reservas activas de apartados.
          </div>

          <div className="kardex-table-wrapper glass-panel">
            <table className="kardex-table">
              <thead>
                <tr>
                  <th>SKU</th>
                  <th>Producto</th>
                  <th>Alerta</th>
                  <th>Disponible neto</th>
                  <th>Mínimo</th>
                  <th>Ventas netas ({repPeriodDays}d)</th>
                  <th>Demanda/día</th>
                  <th>Rotación</th>
                  <th>Sugerido</th>
                  <th>Estimación y explicación</th>
                </tr>
              </thead>
              <tbody>
                {filteredReplenishmentRows.length === 0 ? (
                  <tr>
                    <td colSpan="10" className="empty-state">No hay productos para los filtros de reposición seleccionados.</td>
                  </tr>
                ) : (
                  filteredReplenishmentRows.map((row) => (
                    <tr key={row.productId}>
                      <td><strong>{row.sku}</strong></td>
                      <td>{row.name}</td>
                      <td><span className="kardex-badge">{row.alertLevel}</span></td>
                      <td><strong>{row.availableStock}</strong></td>
                      <td>{row.minStock}</td>
                      <td>{row.netUnitsSold}</td>
                      <td>{row.dailyDemand}</td>
                      <td>{row.rotationRate}x</td>
                      <td><strong>{row.suggestedQty}</strong></td>
                      <td className="kardex-reason-cell">
                        <strong>[{row.estimationStatus}]</strong> {row.explanation}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

export default Kardex;
