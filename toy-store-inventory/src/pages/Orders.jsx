import { scheduleLoad } from '../utils/scheduleLoad';
import React, { useState, useEffect } from 'react';
import { db, layawayRepository, orderRepository, deleteLayaway } from '../services/db';
import LoadingSpinner from '../components/LoadingSpinner';
import { OrderTabs } from '../components/orders/OrderTabs';
import { OrderFilters } from '../components/orders/OrderFilters';
import { OrdersTable } from '../components/orders/OrdersTable';
import { LayawaysTable } from '../components/orders/LayawaysTable';
import { ShippingQuickModal } from '../components/orders/ShippingQuickModal';
import { OrderDetailModal } from '../components/orders/OrderDetailModal';
import { LayawayDetailsModal, LayawayEditModal } from '../components/orders/LayawayModals';
import {
  buildWhatsAppOrderUrl,
  calculateOrderTotals,
  getFilteredOrders,
  partitionOrdersByTab,
} from '../utils/orderHelpers';
import {
  exportOrderInvoicePdf,
  exportOrdersExcel,
  exportOrdersReportPdf,
  exportOrdersWord,
} from '../utils/orderExportService';
import { getTegucigalpaDateISO } from '../utils/reportExporters';
import './Products.css';

const Orders = () => {
  const [orders, setOrders] = useState([]);
  const [products, setProducts] = useState([]);
  const [deliveryMethods, setDeliveryMethods] = useState([]);
  const [paymentMethods, setPaymentMethods] = useState([]);
  const [orderStatuses, setOrderStatuses] = useState([]);
  const [logistics, setLogistics] = useState(null);
  const [savingOrder, setSavingOrder] = useState(false);
  const [selectedOrder, setSelectedOrder] = useState(null);
  const [isExporting, setIsExporting] = useState(false);

  // Layaways state
  const [layaways, setLayaways] = useState([]);
  const [layawayModalOpen, setLayawayModalOpen] = useState(false);
  const [layawayEditModalOpen, setLayawayEditModalOpen] = useState(false);
  const [selectedLayaway, setSelectedLayaway] = useState(null);
  const [editedLayaway, setEditedLayaway] = useState(null);

  // Modals state
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editedOrder, setEditedOrder] = useState(null);
  const [shippingModalOpen, setShippingModalOpen] = useState(false);
  const [shippingOrder, setShippingOrder] = useState(null);

  const [activeTab, setActiveTab] = useState('all');
  const [productToAdd, setProductToAdd] = useState('');

  // Filter state
  const [searchTerm, setSearchTerm] = useState('');
  const [dateFilter, setDateFilter] = useState('all');
  const [customDateStart, setCustomDateStart] = useState(() => {
    const today = getTegucigalpaDateISO();
    return `${today.slice(0, 7)}-01`;
  });
  const [customDateEnd, setCustomDateEnd] = useState(() => getTegucigalpaDateISO());

  const loadData = async () => {
    try {
      const [data, prods, delMethods, payMethods, statuses] = await Promise.all([
        db.getAll('orders'),
        db.getAll('products'),
        db.getAll('delivery_methods'),
        db.getAll('payment_methods'),
        db.getAll('order_statuses'),
      ]);
      data.sort((a, b) => new Date(b.date) - new Date(a.date));
      setOrders(data);
      setProducts(prods);
      setDeliveryMethods(delMethods);
      setPaymentMethods(payMethods);
      setOrderStatuses(statuses);
    } catch (err) {
      console.error('Error al cargar datos principales:', err);
    }

    try {
      const lays = await layawayRepository.getLayaways();
      setLayaways(lays || []);
    } catch (err) {
      console.error('Error al cargar apartados (getLayaways):', err);
      alert('Error cargando la lista de apartados: ' + (err.message || 'Desconocido'));
      setLayaways([]);
    }
  };

  useEffect(() => {
    return scheduleLoad(loadData);
  }, []);



  const { cancelled: cancelledOrders } = partitionOrdersByTab(orders);
  const displayOrders = getFilteredOrders(orders, {
    activeTab,
    dateFilter,
    customDateStart,
    customDateEnd,
    searchTerm,
  });

  const openModal = (order, editMode = false) => {
    setLogistics(null);
    setSelectedOrder(order);
    setEditedOrder({ ...order, items: order.items ? [...order.items] : [] });
    setIsEditing(editMode);
    setIsModalOpen(true);
    setProductToAdd('');
  };

  const closeModal = () => {
    if (savingOrder || (logistics && !confirm('¿Descartar los cambios de logística sin guardar?'))) return;
    setLogistics(null);
    setIsModalOpen(false);
    setSelectedOrder(null);
    setEditedOrder(null);
    setIsEditing(false);
    setProductToAdd('');
  };

  const openShippingModal = (order) => {
    setShippingOrder({ ...order });
    setShippingModalOpen(true);
  };

  const closeShippingModal = () => {
    setShippingModalOpen(false);
    setShippingOrder(null);
  };

  const handleItemQuantityChange = (idx, newQuantity) => {
    if (newQuantity < 1) return;
    const newItems = [...editedOrder.items];
    newItems[idx] = { ...newItems[idx], quantity: Number(newQuantity) };
    const calc = calculateOrderTotals(newItems, editedOrder.deliveryMethodId, deliveryMethods, editedOrder.coupon, editedOrder.adminDiscountValue, editedOrder.adminDiscountType);
    setEditedOrder({ ...editedOrder, items: newItems, subtotal: calc.subtotal, discountAmount: calc.discountAmount, adminDiscountAmount: calc.adminDiscountAmount, total: calc.total });
  };

  const handleRemoveItem = (idx) => {
    const newItems = [...editedOrder.items];
    newItems.splice(idx, 1);
    const calc = calculateOrderTotals(newItems, editedOrder.deliveryMethodId, deliveryMethods, editedOrder.coupon, editedOrder.adminDiscountValue, editedOrder.adminDiscountType);
    setEditedOrder({ ...editedOrder, items: newItems, subtotal: calc.subtotal, discountAmount: calc.discountAmount, adminDiscountAmount: calc.adminDiscountAmount, total: calc.total });
  };

  const handleAddItem = () => {
    if (!productToAdd) return;
    const product = products.find((p) => p.id === productToAdd);
    if (!product) return;

    const existingIdx = editedOrder.items.findIndex((item) => item.product.id === product.id);
    const newItems = [...editedOrder.items];
    if (existingIdx >= 0) {
      newItems[existingIdx] = { ...newItems[existingIdx], quantity: Number(newItems[existingIdx].quantity) + 1 };
    } else {
      newItems.push({ product, quantity: 1 });
    }
    const calc = calculateOrderTotals(newItems, editedOrder.deliveryMethodId, deliveryMethods, editedOrder.coupon, editedOrder.adminDiscountValue, editedOrder.adminDiscountType);
    setEditedOrder({ ...editedOrder, items: newItems, subtotal: calc.subtotal, discountAmount: calc.discountAmount, adminDiscountAmount: calc.adminDiscountAmount, total: calc.total });
    setProductToAdd('');
  };

  const handleDeliveryChange = (methodId) => {
    const calc = calculateOrderTotals(editedOrder.items, methodId, deliveryMethods, editedOrder.coupon, editedOrder.adminDiscountValue, editedOrder.adminDiscountType);
    setEditedOrder({ ...editedOrder, deliveryMethodId: methodId, total: calc.total });
  };

  const handleShippingDeliveryChange = (methodId) => {
    const calc = calculateOrderTotals(shippingOrder.items, methodId, deliveryMethods, shippingOrder.coupon, shippingOrder.adminDiscountValue, shippingOrder.adminDiscountType);
    setShippingOrder({ ...shippingOrder, deliveryMethodId: methodId, total: calc.total });
  };

  // El estado visible solo cambia cuando PostgreSQL confirma la transacción.
  const persistOrder = async (order, patch) => {
    if (savingOrder) return false;
    if (
      patch.status === 'Cancelado' &&
      order.status !== 'Cancelado' &&
      !confirm('¿Cancelar el pedido y ajustar las existencias?')
    ) {
      const reset = (current) => (current?.id === order.id ? { ...current, status: order.status } : current);
      setEditedOrder(reset);
      setShippingOrder(reset);
      return false;
    }

    setSavingOrder(true);
    try {
      const saved = await orderRepository.updateAtomic(order, patch);
      setOrders((list) => list.map((item) => (item.id === saved.id ? saved : item)));
      setSelectedOrder((current) => (current?.id === saved.id ? saved : current));
      await loadData();
      return true;
    } catch (err) {
      const fresh = await db.getAll('orders').catch(() => null);
      const latest = fresh?.find((item) => item.id === order.id);
      if (latest) {
        setSelectedOrder((current) => (current?.id === latest.id ? latest : current));
        if (latest.inventory_revision !== order.inventory_revision) {
          setLogistics(null);
          setIsEditing(false);
          closeShippingModal();
        }
      }
      await loadData();
      alert(err.code === 'P0001' ? err.message : 'No se pudo confirmar el cambio. Revisa el pedido antes de reintentar.');
      return false;
    } finally {
      setSavingOrder(false);
    }
  };

  const saveShippingInfo = async () => {
    const { deliveryMethodId, shippingCompany, trackingNumber, status } = shippingOrder;
    const original = orders.find((o) => o.id === shippingOrder.id);
    if (!original) return;
    if (
      await persistOrder(
        { ...shippingOrder, status: original.status },
        { deliveryMethodId: deliveryMethodId || null, shippingCompany, trackingNumber, status }
      )
    ) {
      closeShippingModal();
    }
  };

  const saveOrder = async () => {
    if (!editedOrder.customerName || !editedOrder.customerName.trim()) {
      alert('El nombre del cliente es obligatorio.');
      return;
    }
    if (editedOrder.customerEmail && editedOrder.customerEmail.trim()) {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(editedOrder.customerEmail)) {
        alert('El correo electrónico tiene un formato inválido.');
        return;
      }
    }
    if (!editedOrder.items.length) {
      alert('El pedido debe contener productos.');
      return;
    }
    const {
      customerName, customerEmail, customerPhone, customerAddress, paymentMethod,
      deliveryMethodId, status, shippingCompany, trackingNumber, items, adminDiscountValue, adminDiscountType,
    } = editedOrder;
    const saved = await persistOrder(selectedOrder, {
      customerName, customerEmail, customerPhone, customerAddress, paymentMethod,
      deliveryMethodId: deliveryMethodId || null, status, shippingCompany, trackingNumber,
      items: items.map((item) => ({ id: item.product.id, quantity: item.quantity })),
      adminDiscountValue, adminDiscountType,
    });
    if (saved) setIsEditing(false);
  };

  const saveLogistics = async () => {
    if (logistics && (await persistOrder(selectedOrder, logistics))) setLogistics(null);
  };

  const handleCancelOrder = (order) => persistOrder(order, { status: 'Cancelado' });

  const changeTrash = async (order, action) => {
    if (savingOrder || order.status !== 'Cancelado') return;
    const message =
      action === 'archive'
        ? '¿Mover este pedido cancelado a la papelera?'
        : '¿Eliminar este registro permanentemente? Esta acción no se puede deshacer.';
    if (!confirm(message)) return;
    setSavingOrder(true);
    try {
      await orderRepository.trashAtomic(order, action);
    } catch (err) {
      alert(err.code === 'P0001' ? err.message : 'No se pudo confirmar la operación. Revisa la lista.');
    } finally {
      await loadData();
      setSavingOrder(false);
    }
  };

  // --- LAYAWAYS LOGIC ---
  const openLayawayModal = (layaway, editMode = false) => {
    setSelectedLayaway(layaway);
    setEditedLayaway({ ...layaway });
    if (editMode) setLayawayEditModalOpen(true);
    else setLayawayModalOpen(true);
  };

  const closeLayawayModal = () => {
    setLayawayModalOpen(false);
    setLayawayEditModalOpen(false);
    setSelectedLayaway(null);
    setEditedLayaway(null);
  };

  const handleCancelLayaway = async (layaway) => {
    if (layaway.status === 'cancelled') { alert('Este apartado ya está cancelado.'); return; }
    if (confirm(`¿Estás seguro de cancelar el apartado de ${layaway.customer_name}?\n\nLos artículos reservados que NO han sido comprados serán devueltos al inventario general inmediatamente.`)) {
      try {
        await layawayRepository.cancelLayaway(layaway.id, layaway.layaway_items);
        await loadData();
        alert('Apartado cancelado y stock devuelto exitosamente.');
      } catch (err) {
        console.error('Error al cancelar el apartado:', err);
        alert(`Hubo un error al cancelar el apartado: ${err.message || JSON.stringify(err)}`);
      }
    }
  };

  const handleUpdateLayawayItemQty = async (item, delta) => {
    try {
      const newQty = item.quantity_reserved + delta;
      if (newQty < item.quantity_bought) {
        alert(`No puedes reservar menos de lo que ya se compró (${item.quantity_bought}).`);
        return;
      }
      await layawayRepository.updateLayawayItemQty(item.id, newQty);
      await loadData();
      const updatedLays = await layawayRepository.getLayaways();
      setSelectedLayaway(updatedLays.find((l) => l.id === selectedLayaway.id));
    } catch (err) {
      console.error('Error actualizando cantidad:', err);
      alert('Error actualizando cantidad: ' + (err.message || 'Desconocido'));
    }
  };

  const handleRemoveLayawayItem = async (item) => {
    if (item.quantity_bought > 0) {
      alert('No puedes eliminar un artículo que ya tiene unidades compradas.');
      return;
    }
    if (confirm('¿Estás seguro de eliminar este artículo del apartado?')) {
      try {
        await layawayRepository.removeLayawayItem(item.id);
        await loadData();
        const updatedLays = await layawayRepository.getLayaways();
        setSelectedLayaway(updatedLays.find((l) => l.id === selectedLayaway.id));
      } catch (err) {
        console.error('Error eliminando artículo:', err);
        alert('Error eliminando artículo: ' + (err.message || 'Desconocido'));
      }
    }
  };

  const handleDeleteLayaway = async (layawayId, code) => {
    if (window.confirm(`¿Estás seguro de que deseas eliminar permanentemente el apartado ${code}? Esta acción no se puede deshacer.`)) {
      try {
        await deleteLayaway(layawayId);
        setLayaways((prev) => prev.filter((l) => l.id !== layawayId));
        alert('Apartado eliminado correctamente');
      } catch (error) {
        console.error(error);
        alert('Error al eliminar');
      }
    }
  };

  const handleAddLayawayItem = async (productId) => {
    const exists = selectedLayaway.layaway_items?.find((i) => i.product_id === productId);
    if (exists) {
      handleUpdateLayawayItemQty(exists, 1);
      return;
    }
    try {
      await layawayRepository.addLayawayItem(selectedLayaway.id, productId, 1);
      await loadData();
      const updatedLays = await layawayRepository.getLayaways();
      setSelectedLayaway(updatedLays.find((l) => l.id === selectedLayaway.id));
    } catch (err) {
      console.error('Error añadiendo artículo:', err);
      alert('Error añadiendo artículo: ' + (err.message || 'Desconocido'));
    }
  };

  const saveLayawayEdit = async () => {
    try {
      await layawayRepository.updateLayaway(editedLayaway.id, {
        event_name: editedLayaway.event_name,
        event_date: editedLayaway.event_date,
      });
      await loadData();
      closeLayawayModal();
    } catch (err) {
      console.error('Error al actualizar apartado:', err);
      alert('Error al guardar los cambios.');
    }
  };

  const generatePDF = async (order) => {
    setIsExporting(true);
    try {
      await exportOrderInvoicePdf(order, deliveryMethods);
    } catch (err) {
      console.error('Error al generar PDF individual:', err);
      alert('Error al generar PDF: ' + err.message);
    } finally {
      setIsExporting(false);
    }
  };

  const sendWhatsApp = (order) => {
    const url = buildWhatsAppOrderUrl(order, deliveryMethods);
    if (!url) {
      alert('El cliente no tiene un número de teléfono registrado.');
      return;
    }
    window.open(url, '_blank');
  };

  const exportToExcel = async () => {
    if (displayOrders.length === 0) { alert('No hay pedidos para exportar.'); return; }
    setIsExporting(true);
    try {
      await exportOrdersExcel(displayOrders, activeTab, deliveryMethods);
    } catch (err) {
      console.error('Error exportando Excel:', err);
      alert('Error al exportar Excel: ' + err.message);
    } finally {
      setIsExporting(false);
    }
  };

  const exportToPDFReport = async () => {
    if (displayOrders.length === 0) { alert('No hay pedidos para exportar.'); return; }
    setIsExporting(true);
    try {
      await exportOrdersReportPdf(displayOrders, activeTab, deliveryMethods);
    } catch (err) {
      console.error('Error exportando PDF:', err);
      alert('Error al exportar PDF: ' + err.message);
    } finally {
      setIsExporting(false);
    }
  };

  const exportToWord = () => {
    if (displayOrders.length === 0) { alert('No hay pedidos para exportar.'); return; }
    try {
      exportOrdersWord(displayOrders, activeTab, deliveryMethods);
    } catch (e) {
      console.error('Error al exportar a Word:', e);
    }
  };

  return (
    <div className="products-page orders-page">
      <div className="page-header">
        <div>
          <h1>Pedidos</h1>
          <p>Supervisa y actualiza el estado de las ventas.</p>
        </div>
        <OrderTabs
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          totalOrdersCount={orders.length}
          cancelledOrdersCount={cancelledOrders.length}
          layawaysCount={layaways.length}
        />
      </div>

      {activeTab !== 'layaways' && (
        <OrderFilters
          searchTerm={searchTerm}
          setSearchTerm={setSearchTerm}
          dateFilter={dateFilter}
          setDateFilter={setDateFilter}
          customDateStart={customDateStart}
          setCustomDateStart={setCustomDateStart}
          customDateEnd={customDateEnd}
          setCustomDateEnd={setCustomDateEnd}
          displayOrdersCount={displayOrders.length}
          onExportPDF={exportToPDFReport}
          onExportExcel={exportToExcel}
          onExportWord={exportToWord}
        />
      )}

      <div className="products-content glass-panel" style={{ padding: '24px' }}>
        {activeTab === 'layaways' ? (
          <LayawaysTable
            layaways={layaways}
            onOpenLayawayModal={openLayawayModal}
            onDeleteLayaway={handleDeleteLayaway}
            onCancelLayaway={handleCancelLayaway}
          />
        ) : (
          <OrdersTable
            displayOrders={displayOrders}
            activeTab={activeTab}
            dateFilter={dateFilter}
            savingOrder={savingOrder}
            onCancelOrder={handleCancelOrder}
            onOpenShippingModal={openShippingModal}
            onOpenModal={openModal}
            onGeneratePDF={generatePDF}
            onSendWhatsApp={sendWhatsApp}
            onChangeTrash={changeTrash}
          />
        )}
      </div>

      {shippingModalOpen && shippingOrder && (
        <ShippingQuickModal
          shippingOrder={shippingOrder}
          orders={orders}
          deliveryMethods={deliveryMethods}
          orderStatuses={orderStatuses}
          savingOrder={savingOrder}
          onClose={closeShippingModal}
          onChangeDelivery={handleShippingDeliveryChange}
          onChangeField={(field, value) => setShippingOrder({ ...shippingOrder, [field]: value })}
          onSave={saveShippingInfo}
        />
      )}

      {isModalOpen && (selectedOrder || editedOrder) && (
        <OrderDetailModal
          selectedOrder={selectedOrder}
          editedOrder={editedOrder}
          setEditedOrder={setEditedOrder}
          isEditing={isEditing}
          setIsEditing={setIsEditing}
          savingOrder={savingOrder}
          logistics={logistics}
          setLogistics={setLogistics}
          products={products}
          productToAdd={productToAdd}
          setProductToAdd={setProductToAdd}
          deliveryMethods={deliveryMethods}
          paymentMethods={paymentMethods}
          orderStatuses={orderStatuses}
          onClose={closeModal}
          onOpenEdit={(order) => openModal(order, true)}
          onSaveOrder={saveOrder}
          onSaveLogistics={saveLogistics}
          onPersistStatus={persistOrder}
          onAddItem={handleAddItem}
          onItemQuantityChange={handleItemQuantityChange}
          onRemoveItem={handleRemoveItem}
          onDeliveryChange={handleDeliveryChange}
        />
      )}

      {layawayModalOpen && selectedLayaway && !layawayEditModalOpen && (
        <LayawayDetailsModal
          selectedLayaway={selectedLayaway}
          products={products}
          onClose={closeLayawayModal}
          onAddLayawayItem={handleAddLayawayItem}
          onUpdateLayawayItemQty={handleUpdateLayawayItemQty}
          onRemoveLayawayItem={handleRemoveLayawayItem}
        />
      )}

      {layawayEditModalOpen && editedLayaway && (
        <LayawayEditModal
          editedLayaway={editedLayaway}
          setEditedLayaway={setEditedLayaway}
          onClose={closeLayawayModal}
          onSave={saveLayawayEdit}
        />
      )}

      {isExporting && <LoadingSpinner fullPage />}
    </div>
  );
};

export default Orders;
