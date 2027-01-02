import React, { useState, useEffect, useRef } from 'react';
import { db, layawayRepository, orderRepository, productRepository } from '../services/db';
import { X, Trash2, CheckCircle, User, Mail, Phone, MapPin, Truck, CreditCard, Copy, AlertCircle, ChevronDown, MessageCircle } from 'lucide-react';
import { hondurasLocations } from '../data/hondurasLocations';
import { useToast } from '../hooks/useToast';
import { useCart } from '../contexts/CartContext';
import { getOptimizedSupabaseUrl } from './OptimizedImage';
import {
  sanitizeHTML,
  validateCustomerName,
  validateCustomerEmail,
  validateCustomerPhone
} from '../utils/checkoutValidation';
import {
  calculateCartSubtotal,
  calculateCouponDiscount,
  calculateDeliveryCost,
  calculateCartTotal,
  aggregateCartByProductId,
  formatSanitizedCartItems,
  formatHnlCurrency,
  generateCheckoutIdempotencyKey
} from '../utils/cartCalculations';
import {
  trackInitiateCheckout,
  trackPurchase,
  getMetaCookies
} from '../utils/metaPixel';
import './CheckoutModal.css';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

const CheckoutModal = ({ isOpen, onClose }) => {
  const { showToast } = useToast();
  const {
    cart,
    isLayawayMode,
    updateQuantity,
    removeItem,
    clearCart,
    syncCartWithServer
  } = useCart();

  const initializedForCurrentOpen = useRef(false);
  const checkoutAttemptKeyRef = useRef(null);
  const submittedAttempt = useRef(false);

  const [layawayInfo, setLayawayInfo] = useState({ eventName: '', eventDate: '' });
  const [copied, setCopied] = useState(false);
  const [wrapGift, setWrapGift] = useState(false);
  const [deliveryOption, setDeliveryOption] = useState('party');
  const [checkoutError, setCheckoutError] = useState(null);
  const [isCartExpandedMobile, setIsCartExpandedMobile] = useState(false);

  const [customerInfo, setCustomerInfo] = useState({ name: '', email: '', phone: '', address: '', department: '', municipality: '' });
  const [orderComplete, setOrderComplete] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState('');
  const [availableMethods, setAvailableMethods] = useState([]);
  const [deliveryMethodId, setDeliveryMethodId] = useState('');
  const [availableDeliveryMethods, setAvailableDeliveryMethods] = useState([]);
  const [couponInput, setCouponInput] = useState('');
  const [appliedCoupon, setAppliedCoupon] = useState(null);
  const [_couponError, _setCouponError] = useState('');
  const [_activeCouponsCount, _setActiveCouponsCount] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [completedOrderNumber, setCompletedOrderNumber] = useState(null);
  const [completedOrderDetails, setCompletedOrderDetails] = useState(null);

  const focusAndScrollToField = (selector) => {
    const el = document.querySelector(selector);
    if (el) {
      el.focus();
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  };

  // 1. Bloqueo y restauración del scroll del body
  useEffect(() => {
    if (!isOpen) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [isOpen]);

  // 2. Inicialización limpia ejecutada una sola vez por cada transición cerrado -> abierto
  useEffect(() => {
    if (!isOpen) {
      initializedForCurrentOpen.current = false;
      return;
    }

    if (initializedForCurrentOpen.current) return;
    initializedForCurrentOpen.current = true;

    setOrderComplete(false);
    setCompletedOrderNumber(null);
    setCompletedOrderDetails(null);
    setCheckoutError(null);
    setCustomerInfo({ name: '', email: '', phone: '', address: '', department: '', municipality: '' });
    setLayawayInfo({ eventName: '', eventDate: '' });
    setCopied(false);
    setWrapGift(false);
    setDeliveryOption('party');
    setCouponInput('');
    setAppliedCoupon(null);
    _setCouponError('');
    setDeliveryMethodId('');
    setIsCartExpandedMobile(false);
    checkoutAttemptKeyRef.current = generateCheckoutIdempotencyKey();
    submittedAttempt.current = false;

    if (cart && cart.length > 0) {
      syncCartWithServer({ notifyUser: true });
      try {
        const currentSub = calculateCartSubtotal(cart);
        trackInitiateCheckout(cart, currentSub);
      } catch (analyticsErr) {
        console.warn('[Analytics] Error tracking InitiateCheckout (no crítico):', analyticsErr?.message || analyticsErr);
      }
    }

    const initData = async () => {
      try {
        const [methods, dMethods] = await Promise.all([
          db.getAll('payment_methods').catch(e => { console.error('Error fetching payment methods:', e); return []; }),
          db.getAll('delivery_methods').catch(e => { console.error('Error fetching delivery methods:', e); return []; }),
        ]);
        setAvailableMethods(methods);
        if (methods.length > 0) setPaymentMethod(methods[0].name);
        setAvailableDeliveryMethods(dMethods);
      } catch (error) {
        console.error('Critical error in initData:', error);
      }
    };
    initData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, syncCartWithServer]);

  const _handleApplyCoupon = async (e) => {
    e?.preventDefault();
    _setCouponError('');
    if (!couponInput.trim()) return;

    try {
      const response = await db.validateCoupon(couponInput.trim(), {
        subtotal: cartSubtotal,
        customerEmail: customerInfo.email
      });

      if (response && response.valid) {
        setAppliedCoupon({
          code: response.code,
          discountType: response.discountType,
          discountValue: response.discountValue,
          discountAmount: response.discountAmount
        });
        setCouponInput('');
        showToast(response.message || '¡Cupón aplicado exitosamente!', 'success');
      } else {
        _setCouponError(response?.message || 'Cupón inválido o expirado.');
      }
    } catch (err) {
      console.error('Error al validar cupón:', err);
      _setCouponError('Ocurrió un error al validar el cupón.');
    }
  };

  const handleCopyGuestLink = () => {
    const link = `https://joababyshophn.com/apartado/${completedOrderNumber}`;
    navigator.clipboard.writeText(link)
      .then(() => {
        setCopied(true);
        showToast('¡Enlace de invitados copiado!', 'success');
        setTimeout(() => setCopied(false), 3000);
      })
      .catch(err => {
        console.error('Error copying link:', err);
        showToast('No se pudo copiar el enlace. Cópialo manualmente.', 'warning');
      });
  };

  const handleCopyOrderNumber = () => {
    if (!completedOrderNumber) return;
    navigator.clipboard.writeText(completedOrderNumber)
      .then(() => {
        setCopied(true);
        showToast('¡Número de pedido copiado!', 'success');
        setTimeout(() => setCopied(false), 3000);
      })
      .catch(err => {
        console.error('Error copying order number:', err);
        showToast('No se pudo copiar el número. Cópialo manualmente.', 'warning');
      });
  };

  const handleCheckout = async (e) => {
    e.preventDefault();
    if (cart.length === 0 || isSubmitting) return;

    const nameValidation = validateCustomerName(customerInfo.name);
    if (!nameValidation.isValid) {
      showToast(nameValidation.error, 'warning');
      focusAndScrollToField('#checkout-name-input');
      return;
    }
    const sanitizedName = nameValidation.sanitized;

    const emailValidation = validateCustomerEmail(customerInfo.email);
    if (!emailValidation.isValid) {
      showToast(emailValidation.error, 'warning');
      focusAndScrollToField('#checkout-email-input');
      return;
    }

    const phoneValidation = validateCustomerPhone(customerInfo.phone);
    if (!phoneValidation.isValid) {
      showToast(phoneValidation.error, 'warning');
      focusAndScrollToField('#checkout-phone-input');
      return;
    }
    const phoneRaw = phoneValidation.value;

    const sanitizedAddress = sanitizeHTML(customerInfo.address);
    const sanitizedEventName = sanitizeHTML(layawayInfo.eventName);

    const hasLayawayGifts = cart.some(item => item.isLayawayItem);
    const isPartyDelivery = hasLayawayGifts && deliveryOption === 'party';

    if (!isLayawayMode) {
      if (!isPartyDelivery && !isPickUp) {
        if (!customerInfo.department) {
          showToast('Por favor selecciona un departamento.', 'warning');
          focusAndScrollToField('#checkout-department-select');
          return;
        }
        if (!customerInfo.municipality) {
          showToast('Por favor selecciona un municipio.', 'warning');
          focusAndScrollToField('#checkout-municipality-select');
          return;
        }
        if (!sanitizedAddress) {
          showToast('La dirección de envío es requerida.', 'warning');
          focusAndScrollToField('#checkout-address-input');
          return;
        }
      }
      if (!isPartyDelivery && !deliveryMethodId) {
        showToast('Por favor selecciona un método de envío.', 'warning');
        focusAndScrollToField('#checkout-delivery-select');
        return;
      }
      if (!paymentMethod) {
        showToast('Por favor selecciona un método de pago.', 'warning');
        focusAndScrollToField('#checkout-payment-select');
        return;
      }
    } else {
      if (!sanitizedEventName) {
        showToast('El nombre del cumpleañero u ocasión es requerido.', 'warning');
        focusAndScrollToField('#checkout-event-name-input');
        return;
      }
      if (!layawayInfo.eventDate) {
        showToast('La fecha del evento es requerida.', 'warning');
        focusAndScrollToField('#checkout-event-date-input');
        return;
      }
    }

    setIsSubmitting(true);

    try {
      // Aggregate quantities by product ID for accurate frontend validation
      // Un reintento puede corresponder a una venta que ya agotó las existencias.
      const aggregatedCart = submittedAttempt.current && !isLayawayMode
        ? {} : aggregateCartByProductId(cart);

      for (const item of Object.values(aggregatedCart)) {
        console.log(`[Frontend Validation] Validating item:`, item.product.name, `ID:`, item.product.id);
        const dbProduct = await productRepository.getById(item.product.id);

        if (!dbProduct) {
          showToast(`El producto "${item.product.name}" ya no existe en el sistema. Por favor, elimínalo de tu carrito.`, 'error');
          setIsSubmitting(false);
          return;
        }

        console.log(`[Frontend Validation] DB Stock for ${item.product.name} is:`, dbProduct.stock);

        if (item.isLayawayItem && (item.layawayCode || item.layawayId)) {
          // Validar disponibilidad de apartado mediante RPC pública segura
          try {
            const layawayPublic = await layawayRepository.getPublicByCode(item.layawayCode || item.layawayId);
            if (layawayPublic && layawayPublic.items) {
              const matchingItem = layawayPublic.items.find(i => (i.product_id || i.id) === item.product.id);
              if (matchingItem) {
                const remaining = matchingItem.quantity_remaining !== undefined 
                  ? matchingItem.quantity_remaining 
                  : (matchingItem.quantity_reserved - matchingItem.quantity_bought);

                if (remaining <= 0 && dbProduct.stock <= 0) {
                  showToast(`El artículo "${item.product.name}" ya fue completado y no hay más stock general disponible.`, 'error');
                  setIsSubmitting(false);
                  return;
                }
              }
            }
          } catch (layErr) {
            console.warn('[CheckoutModal] No se pudo verificar apartado previamente:', layErr);
          }
          continue; // Pasa validación previa; el backend create_order_atomic valida con bloqueo
        }

        if (dbProduct.stock < item.quantity) {
          const stockMsg = `Stock insuficiente para "${item.product.name}". Disponible: ${dbProduct.stock}, solicitado: ${item.quantity}.`;
          setCheckoutError(stockMsg);
          showToast(stockMsg, 'error');
          syncCartWithServer({ notifyUser: false });
          setIsSubmitting(false);
          return;
        }
      }
    } catch (stockErr) {
      console.error('Error validando stock:', stockErr);
      
      // If the error is from .single() finding 0 rows
      if (stockErr.code === 'PGRST116' || stockErr.message?.includes('0 rows')) {
        showToast(`Uno de los productos en tu carrito ya no existe o fue eliminado del sistema. Por favor, elimínalo de tu carrito e intenta de nuevo.`, 'error');
      } else {
        showToast(`Error al verificar disponibilidad de productos: ${stockErr.message}`, 'error');
      }
      setIsSubmitting(false);
      return; // CRITICAL: Stop submission if frontend validation throws an error
    }

    try {
      if (isLayawayMode) {
        const layawayData = {
          customer_name: sanitizedName,
          customer_email: customerInfo.email.trim(),
          customer_phone: phoneRaw,
          event_name: sanitizedEventName,
          event_date: layawayInfo.eventDate,
          status: 'active'
        };

        const newLayaway = await layawayRepository.create(layawayData, cart);

        const runEdgeFunction = async () => {
          try {
            const functionUrl = `${supabaseUrl}/functions/v1/send-layaway-code`;
            const payload = {
              layaway_id: newLayaway.id || newLayaway.code
            };

            await fetch(functionUrl, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${supabaseKey}`
              },
              body: JSON.stringify(payload)
            });
          } catch (funcErr) {
            console.warn('Llamada a Edge Function falló (no crítica):', funcErr.message);
          }
        };
        runEdgeFunction();

        const layawaySubtotal = calculateCartSubtotal(cart);
        setCompletedOrderNumber(newLayaway.code);
        setCompletedOrderDetails({
          orderId: newLayaway.code,
          amount: layawaySubtotal,
          paymentMethod: 'Apartado / Abono',
          isLayaway: true,
          eventName: sanitizedEventName
        });
        clearCart(true);
        setOrderComplete(true);

        // Tracking Purchase en Meta Pixel para Apartado (Fail-Safe)
        try {
          trackPurchase({
            orderId: newLayaway.code,
            value: layawaySubtotal,
            items: cart,
            currency: 'HNL'
          });
        } catch (analyticsErr) {
          console.warn('[Analytics] Error tracking Layaway Purchase (no crítico):', analyticsErr?.message || analyticsErr);
        }
      } else {
        const firstLayawayItem = cart.find(item => item.isLayawayItem && item.layawayId);
        const hasLayawayGifts = cart.some(item => item.isLayawayItem);
        const isPartyDelivery = hasLayawayGifts && deliveryOption === 'party';

        const currentSubtotal = calculateCartSubtotal(cart);
        const currentDiscount = calculateCouponDiscount(currentSubtotal, appliedCoupon);
        const selectedDelivery = availableDeliveryMethods.find(m => m.id === deliveryMethodId);
        const deliveryCost = calculateDeliveryCost({ isLayawayMode, hasLayawayGifts, deliveryOption, selectedDelivery });
        const finalTotal = calculateCartTotal({ subtotal: currentSubtotal, discountAmount: currentDiscount, deliveryCost });

        const sanitizedCart = formatSanitizedCartItems(cart);

        const deliveryMethodName = isPartyDelivery 
          ? 'Entregar directamente el día de la fiesta' 
          : (selectedDelivery ? selectedDelivery.name : 'Envío estándar');

        // La clave permanece estable hasta confirmar o cerrar el formulario.
        // El servidor compara también entrega, comprador, cupón y cantidades.
        checkoutAttemptKeyRef.current ??= generateCheckoutIdempotencyKey();

        const orderData = {
          idempotencyKey: checkoutAttemptKeyRef.current,
          customerName: sanitizedName,
          customerEmail: customerInfo.email.trim(),
          customerPhone: phoneRaw,
          customerAddress: isPartyDelivery 
            ? 'ENTREGAR DIRECTAMENTE EN LA FIESTA (ENVÍO GRATIS)'
            : (isPickUp ? `RECOJO EN TIENDA - ${customerInfo.municipality}, ${customerInfo.department}` : `${sanitizedAddress}, ${customerInfo.municipality}, ${customerInfo.department}`),
          department: isPartyDelivery ? 'FIESTA' : customerInfo.department,
          municipality: isPartyDelivery ? 'FIESTA' : customerInfo.municipality,
          paymentMethod,
          deliveryMethodId: isPartyDelivery ? null : deliveryMethodId,
          deliveryMethodName,
          items: sanitizedCart,
          subtotal: currentSubtotal,
          coupon: appliedCoupon,
          discountAmount: currentDiscount,
          deliveryCost,
          total: finalTotal,
          status: 'Pendiente',
          date: new Date().toISOString(),
          is_layaway_order: !!firstLayawayItem,
          layaway_id: firstLayawayItem ? (firstLayawayItem.layawayId || firstLayawayItem.layawayCode) : null,
          layaway_code: firstLayawayItem ? (firstLayawayItem.layawayCode || firstLayawayItem.layawayId) : null,
          delivery_type: isPartyDelivery ? 'party' : 'standard',
          wrap_gift: hasLayawayGifts ? wrapGift : false
        };

        try {
          submittedAttempt.current = true;
          const newOrder = await orderRepository.create(orderData, cart);

          const finalId =
            newOrder?.order_id_custom ||
            (newOrder?.order_number
              ? `JBS-${String(newOrder.order_number).padStart(4, '0')}`
              : newOrder?.id);

          if (!finalId) {
            throw new Error(
              'El pedido fue procesado, pero no se recibió su número de confirmación.'
            );
          }

          // Enviar correo de confirmación y CAPI en segundo plano de manera no bloqueante
          const runOrderEmailEdgeFunction = async () => {
            try {
              let metaCapiData = null;
              try {
                metaCapiData = {
                  event_id: finalId,
                  ...getMetaCookies()
                };
              } catch {
                // Seguro
              }

              const functionUrl = `${supabaseUrl}/functions/v1/send-order-confirmation`;
              const payload = {
                order_id: newOrder.id || finalId,
                meta_capi: metaCapiData
              };

              await fetch(functionUrl, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'Authorization': `Bearer ${supabaseKey}`
                },
                body: JSON.stringify(payload)
              });
            } catch (funcErr) {
              console.warn('Llamada a Edge Function send-order-confirmation falló (no crítica):', funcErr.message);
            }
          };
          runOrderEmailEdgeFunction();

          const confirmedTotal = Number(newOrder?.total ?? finalTotal);

          // Tracking estándar Purchase en Meta Pixel (Client-Side con deduplicación por finalId)
          try {
            trackPurchase({
              orderId: finalId,
              value: confirmedTotal,
              items: cart,
              currency: 'HNL'
            });
          } catch (analyticsErr) {
            console.warn('[Analytics] Error tracking Purchase (no crítico):', analyticsErr?.message || analyticsErr);
          }

          setCompletedOrderNumber(finalId);
          setCompletedOrderDetails({
            orderId: finalId,
            amount: confirmedTotal,
            paymentMethod: paymentMethod,
            isLayaway: false,
            isLayawayGift: !!firstLayawayItem,
            layawayCode: firstLayawayItem ? (firstLayawayItem.layawayCode || firstLayawayItem.layawayId) : null
          });
          checkoutAttemptKeyRef.current = null;
          submittedAttempt.current = false;
          setOrderComplete(true);
          clearCart(false);
        } catch (insertErr) {
          console.error('CRITICAL: Error al insertar el pedido en Supabase:', insertErr);
          
          const errMsg = insertErr.message || '';
          let friendlyError = errMsg;
          
          // Matches: "STOCK_INSUFICIENTE:..." OR "Stock insuficiente para..." OR "no cuenta con suficiente stock disponible"
          const isStockError = errMsg.toUpperCase().includes('STOCK INSUFICIENTE') || 
                               errMsg.toUpperCase().includes('STOCK_INSUFICIENTE') || 
                               errMsg.toLowerCase().includes('stock disponible') ||
                               errMsg.toLowerCase().includes('suficiente stock');
          if (insertErr.code === 'PT409') {
            friendlyError = 'Este intento ya corresponde a otro pedido. Confírmalo antes de cerrar y comenzar una compra nueva.';
          } else if (isStockError) {
            let available = null;
            let requested = null;
            const dispMatch = errMsg.match(/disponible:\s*(\d+)/i);
            const solMatch = errMsg.match(/solicitado:\s*(\d+)/i);
            if (dispMatch) available = dispMatch[1];
            if (solMatch) requested = solMatch[1];

            const nameMatch = errMsg.match(/STOCK_INSUFICIENTE:\s*([^|]+)|para\s+"([^"]+)"|El producto\s+"([^"]+)"/i);
            const productName = nameMatch ? (nameMatch[1] || nameMatch[2] || nameMatch[3]) : null;

            if (productName && available !== null && requested !== null) {
              friendlyError = `Stock insuficiente para "${productName.trim()}". Disponible: ${available}, solicitado: ${requested}. Actualizamos tu carrito con la existencia vigente.`;
            } else {
              friendlyError = errMsg;
            }
            syncCartWithServer({ notifyUser: false });
          } else if (insertErr.message?.includes('RLS') || insertErr.code === '42501') {
            friendlyError = 'Error de permisos al crear el pedido. Por favor contacta al administrador.';
          } else if (/failed to fetch|network|timeout|load failed|abort/i.test(errMsg)) {
            friendlyError = 'No se recibió respuesta del servidor. Reintenta sin cerrar esta ventana ni cambiar los datos del pedido.';
          } else {
            friendlyError = `No se pudo procesar tu pedido: ${errMsg || 'Error desconocido'}. Por favor verifica tus datos o intenta nuevamente.`;
          }
          
          setCheckoutError(friendlyError);
          showToast(friendlyError, 'error');
          setIsSubmitting(false);
          return;
        }
      }
    } catch (err) {
      console.error('Error detallado en checkout:', err);
      const msg = err.message || 'Error desconocido al procesar tu solicitud.';
      setCheckoutError(msg);
      showToast(`Hubo un error al procesar tu solicitud: ${msg}. Inténtalo de nuevo.`, 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const isManualTransferOrAbono = () => {
    if (completedOrderDetails?.isLayaway || isLayawayMode) return true;
    const method = (completedOrderDetails?.paymentMethod || paymentMethod || '').toLowerCase();
    return (
      method.includes('transferencia') ||
      method.includes('manual') ||
      method.includes('abono') ||
      method.includes('depósito') ||
      method.includes('deposito') ||
      method.includes('efectivo') ||
      !method
    );
  };

  const getWhatsAppPaymentLink = () => {
    const orderId = completedOrderDetails?.orderId || completedOrderNumber;
    if (!orderId) return 'https://wa.me/50499661107';

    const rawAmount = completedOrderDetails?.amount !== undefined ? completedOrderDetails.amount : 0;
    const formattedAmount = Number(rawAmount).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });

    let message;
    if (completedOrderDetails?.isLayaway || isLayawayMode) {
      const eventPart = completedOrderDetails?.eventName ? ` para el evento "${completedOrderDetails.eventName}"` : '';
      message = `¡Hola Joa Baby Shop! 🧸 Acabo de crear mi lista de apartado *${orderId}*${eventPart}. El monto de abono pendiente es de *L. ${formattedAmount}*. ¿Me podrían indicar los datos de transferencia para coordinar el pago?`;
    } else if (completedOrderDetails?.isLayawayGift) {
      message = `¡Hola Joa Baby Shop! 🧸 Acabo de realizar el pedido *#${orderId}* como abono/regalo para el apartado *${completedOrderDetails.layawayCode}* por un monto de *L. ${formattedAmount}*. Adjunto el comprobante de transferencia para confirmarlo.`;
    } else {
      const method = completedOrderDetails?.paymentMethod || paymentMethod || 'Transferencia Bancaria';
      message = `¡Hola Joa Baby Shop! 🧸 Acabo de realizar el pedido *#${orderId}* con método de pago *${method}* por un monto de *L. ${formattedAmount}*. Adjunto mi comprobante para procesar la orden.`;
    }

    return `https://wa.me/50499661107?text=${encodeURIComponent(message)}`;
  };

  useEffect(() => {
    if (!isOpen) return;
    const handleEsc = (e) => {
      if (e.key === 'Escape' && !isSubmitting) onClose?.();
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [isOpen, isSubmitting, onClose]);

  if (!isOpen) return null;

  const cartSubtotal = calculateCartSubtotal(cart);
  const cartDiscountAmount = calculateCouponDiscount(cartSubtotal, appliedCoupon);
  const hasLayawayGifts = cart.some(item => item.isLayawayItem);
  const selectedDelivery = availableDeliveryMethods.find(m => m.id === deliveryMethodId);
  const deliveryCostUI = calculateDeliveryCost({ isLayawayMode, hasLayawayGifts, deliveryOption, selectedDelivery });
  const cartTotalAmount = calculateCartTotal({ subtotal: cartSubtotal, discountAmount: cartDiscountAmount, deliveryCost: deliveryCostUI });

  let filteredDeliveryMethods = availableDeliveryMethods;
  if (customerInfo.municipality !== 'San Pedro Sula') {
    filteredDeliveryMethods = availableDeliveryMethods.filter(m => !m.name.toLowerCase().includes('pick up') && !m.name.toLowerCase().includes('pickup'));
  }
  const isPickUp = !!selectedDelivery && (selectedDelivery.name.toLowerCase().includes('pick up') || selectedDelivery.name.toLowerCase().includes('pickup'));

  return (
    <div className="modal-overlay checkout-modal-overlay" onClick={onClose} role="dialog" aria-modal="true" aria-labelledby="checkout-modal-title">
      <div className="modal-content glass-panel checkout-modal" onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h2 id="checkout-modal-title">{isLayawayMode ? 'Crear Lista de Apartado' : 'Carrito de Compras'}</h2>
          <button type="button" className="btn-close-modal" aria-label="Cerrar modal de compra" onClick={onClose}><X size={20} aria-hidden="true" /></button>
        </div>

        <div className="checkout-body">
          {orderComplete ? (
            <div className="success-state">
              <div className="success-icon-wrapper">
                <CheckCircle size={80} />
              </div>
              <h3>{isLayawayMode ? '¡Apartado creado con éxito!' : '¡Pedido completado!'}</h3>
              <p>
                {isLayawayMode 
                  ? 'Tu lista de regalos ha sido creada. Guarda tu código único para compartir:'
                  : 'Gracias por tu compra en Joa Baby Shop. Tu número de pedido es:'
                }
                <strong style={{ display: 'block', fontSize: '1.4rem', color: 'var(--accent-primary)', marginTop: '10px' }}>
                  {completedOrderNumber}
                </strong>
              </p>

              {isManualTransferOrAbono() && (
                <div className="cro-whatsapp-success-box">
                  <p className="cro-whatsapp-notice">
                    {completedOrderDetails?.isLayaway || isLayawayMode
                      ? '⚡ Coordina tu abono inicial para activar tu apartado de inmediato:'
                      : '⚡ Reporta tu comprobante de pago para procesar y despachar tu pedido:'}
                  </p>
                  <a
                    href={getWhatsAppPaymentLink()}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="cro-whatsapp-btn"
                  >
                    <MessageCircle size={20} />
                    <span>
                      {completedOrderDetails?.isLayaway || isLayawayMode
                        ? 'Confirmar Abono por WhatsApp'
                        : 'Enviar Comprobante por WhatsApp'}
                    </span>
                  </a>
                  <p className="cro-whatsapp-subtext">
                    Pedido: <strong>{completedOrderDetails?.orderId || completedOrderNumber}</strong> • Pendiente: <strong>L. {Number(completedOrderDetails?.amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
                  </p>
                </div>
              )}

              <div style={{ marginTop: '16px', marginBottom: '16px', display: 'flex', justifyContent: 'center', gap: '10px' }}>
                {isLayawayMode ? (
                  <button 
                    type="button"
                    onClick={handleCopyGuestLink} 
                    className="confirm-order-btn" 
                    style={{ background: '#0d9488', width: 'auto', padding: '10px 20px', fontSize: '0.9rem', display: 'flex', alignItems: 'center', gap: '8px' }}
                  >
                    <Copy size={16} />
                    {copied ? '¡Enlace Copiado! 👍' : 'Copiar Enlace de Invitados'}
                  </button>
                ) : (
                  <button 
                    type="button"
                    onClick={handleCopyOrderNumber} 
                    className="confirm-order-btn" 
                    style={{ background: '#0d9488', width: 'auto', padding: '10px 20px', fontSize: '0.9rem', display: 'flex', alignItems: 'center', gap: '8px' }}
                  >
                    <Copy size={16} />
                    {copied ? '¡Número Copiado! 👍' : 'Copiar Número de Pedido'}
                  </button>
                )}
              </div>

              <p>
                {isLayawayMode
                  ? 'Hemos enviado un correo electrónico con los detalles y el enlace directo para tus invitados.'
                  : 'Hemos enviado un correo electrónico con la confirmación y comenzaremos a procesar tu pedido pronto.'
                }
              </p>
              <button type="button" className="confirm-order-btn" style={{ maxWidth: '200px', marginTop: '10px' }} onClick={onClose}>Cerrar</button>
            </div>
          ) : (
            <>
              <div className="checkout-content">
                <div className="cart-column">
                  {cart.length > 0 && (
                    <div 
                      className="cart-column-mobile-summary"
                      onClick={() => setIsCartExpandedMobile(!isCartExpandedMobile)}
                      role="button"
                      tabIndex={0}
                      aria-expanded={isCartExpandedMobile}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setIsCartExpandedMobile(!isCartExpandedMobile);
                        }
                      }}
                    >
                      <div className="cart-column-mobile-info">
                        <span className="cart-column-mobile-title">
                          {isLayawayMode ? 'Juguetes a Reservar' : 'Resumen del Carrito'}
                        </span>
                        <span className="cart-column-mobile-count">
                          ({cart.reduce((acc, item) => acc + item.quantity, 0)} {cart.reduce((acc, item) => acc + item.quantity, 0) === 1 ? 'producto' : 'productos'})
                        </span>
                      </div>
                      <div className="cart-column-mobile-action">
                        <span className="cart-column-mobile-subtotal">
                          L. {cartSubtotal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </span>
                        <button 
                          type="button" 
                          className="cart-toggle-btn"
                          aria-label={isCartExpandedMobile ? 'Ocultar productos' : 'Ver productos'}
                          onClick={(e) => {
                            e.stopPropagation();
                            setIsCartExpandedMobile(!isCartExpandedMobile);
                          }}
                        >
                          <span>{isCartExpandedMobile ? 'Ocultar' : 'Ver'}</span>
                          <ChevronDown 
                            size={18} 
                            className={`cart-toggle-icon ${isCartExpandedMobile ? 'open' : ''}`} 
                          />
                        </button>
                      </div>
                    </div>
                  )}

                  <h3 className="column-title desktop-only-title">{isLayawayMode ? 'Juguetes a Reservar' : 'Carrito de Compras'}</h3>
                  {cart.length === 0 ? (
                    <p className="empty-state">Tu carrito está vacío.</p>
                  ) : (
                    <div className={`cart-items-scroll ${isCartExpandedMobile ? 'mobile-expanded' : 'mobile-collapsed'}`}>
                      <div className="cart-items-list">
                        {cart.map((item, index) => (
                          <div key={item.product.id} className="cart-item-card">
                            <img src={getOptimizedSupabaseUrl(item.product.imageUrl, 150, 70, 'webp')} alt={item.product.name} className="item-card-img" loading="lazy" decoding="async" />
                            <div className="item-card-details">
                              <div className="item-card-header">
                                <h4>{item.product.name}</h4>
                              </div>
                              <div className="item-card-footer">
                                <div className="item-qty-selector">
                                  <button type="button" aria-label={`Disminuir cantidad de ${item.product.name}`} onClick={() => updateQuantity(index, -1)} disabled={item.quantity <= 1}>-</button>
                                  <span>{item.quantity}</span>
                                  <button type="button" aria-label={`Aumentar cantidad de ${item.product.name}`} onClick={() => updateQuantity(index, 1)}>+</button>
                                </div>
                                <div className="item-card-subtotal">
                                  L. {((item.product.discountPrice || item.product.sellingPrice) * item.quantity).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                </div>
                                <button type="button" className="item-remove-btn" aria-label={`Eliminar ${item.product.name}`} onClick={() => removeItem(index)}>
                                  <Trash2 size={16} aria-hidden="true" />
                                </button>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div className="form-column">
                  <form 
                    id="checkout-form-data" 
                    className="checkout-form" 
                    onSubmit={handleCheckout}
                    onInvalid={(e) => {
                      e.target?.scrollIntoView({ block: 'center', behavior: 'smooth' });
                    }}
                  >
                    {checkoutError && (
                      <div className="checkout-error-card">
                        <AlertCircle size={20} aria-hidden="true" />
                        <div className="checkout-error-card-content">
                          <div className="checkout-error-card-title">Aviso de Validación</div>
                          <div>{checkoutError}</div>
                        </div>
                        <button 
                          type="button" 
                          className="checkout-error-card-close" 
                          aria-label="Descartar aviso de error"
                          onClick={() => setCheckoutError(null)}
                          title="Descartar aviso"
                        >
                          <X size={16} aria-hidden="true" />
                        </button>
                      </div>
                    )}
                    {isLayawayMode && (
                      <div className="layaway-notice-card" style={{ background: '#fdf2f8', border: '1px solid #fbcfe8', borderRadius: '12px', padding: '16px', marginBottom: '20px', color: '#db2777', fontSize: '0.88rem', fontWeight: 600, display: 'flex', gap: '8px', lineHeight: '1.4' }}>
                        <span>ℹ️</span>
                        <span>Tu apartado se reservará por 30 días sin costo inicial de entrega. Los invitados que elijan juguetes de tu lista cubrirán el costo de envío al realizar su compra.</span>
                      </div>
                    )}
                    <div className="form-section">
                      <div className="section-header-simple">
                        <User size={14} aria-hidden="true" />
                        <h3>TU CONTACTO</h3>
                      </div>
                      <div className="form-input-group">
                        <User className="input-icon" size={18} aria-hidden="true" />
                        <label htmlFor="checkout-name-input" className="sr-only">Nombre completo</label>
                        <input 
                          id="checkout-name-input"
                          type="text" 
                          placeholder="Nombre completo" 
                          aria-label="Nombre completo"
                          required 
                          value={customerInfo.name} 
                          onChange={e => setCustomerInfo({ ...customerInfo, name: e.target.value })} 
                        />
                      </div>
                      <div className="form-input-group">
                        <Mail className="input-icon" size={18} aria-hidden="true" />
                        <label htmlFor="checkout-email-input" className="sr-only">Correo electrónico</label>
                        <input 
                          id="checkout-email-input"
                          type="email" 
                          placeholder="Correo electrónico" 
                          aria-label="Correo electrónico"
                          required 
                          value={customerInfo.email} 
                          onChange={e => setCustomerInfo({ ...customerInfo, email: e.target.value })} 
                        />
                      </div>
                      <div className="form-input-group">
                        <Phone className="input-icon" size={18} aria-hidden="true" />
                        <label htmlFor="checkout-phone-input" className="sr-only">Teléfono móvil</label>
                        <input 
                          id="checkout-phone-input"
                          type="tel" 
                          placeholder="Teléfono móvil" 
                          aria-label="Teléfono móvil"
                          required 
                          value={customerInfo.phone} 
                          onChange={e => setCustomerInfo({ ...customerInfo, phone: e.target.value })} 
                        />
                      </div>
                    </div>

                    {!isLayawayMode && hasLayawayGifts && (
                      <div className="form-section">
                        <div className="section-header-simple">
                          <Truck size={14} />
                          <h4>OPCIONES DE REGALO</h4>
                        </div>
                        <label className="checkbox-label" style={{ display: 'flex', alignItems: 'center', gap: '10px', margin: '12px 0', fontWeight: 600, color: 'var(--text-primary)', cursor: 'pointer' }}>
                          <input 
                            type="checkbox" 
                            checked={wrapGift} 
                            onChange={e => setWrapGift(e.target.checked)} 
                            style={{ width: '18px', height: '18px' }}
                          />
                          ¿Deseas envolver para regalo? (Gratis)
                        </label>

                        <div className="delivery-option-selector" style={{ margin: '16px 0' }}>
                          <span style={{ fontWeight: 600, fontSize: '0.88rem', color: '#64748b', display: 'block', marginBottom: '8px' }}>Opciones de entrega de regalos:</span>
                          <label className="radio-label" style={{ display: 'flex', alignItems: 'center', gap: '10px', margin: '8px 0', cursor: 'pointer', fontWeight: 500 }}>
                            <input 
                              type="radio" 
                              name="deliveryOption" 
                              value="party" 
                              checked={deliveryOption === 'party'} 
                              onChange={() => setDeliveryOption('party')} 
                            />
                            <span>Entregar directamente el día de la fiesta (Envío GRATIS)</span>
                          </label>
                          <label className="radio-label" style={{ display: 'flex', alignItems: 'center', gap: '10px', margin: '8px 0', cursor: 'pointer', fontWeight: 500 }}>
                            <input 
                              type="radio" 
                              name="deliveryOption" 
                              value="standard" 
                              checked={deliveryOption === 'standard'} 
                              onChange={() => setDeliveryOption('standard')} 
                            />
                            <span>Enviar a mi dirección personal (Aplica tarifa normal de envío)</span>
                          </label>
                        </div>
                      </div>
                    )}

                    {isLayawayMode ? (
                      <div className="form-section">
                        <div className="section-header-simple">
                          <CheckCircle size={14} aria-hidden="true" />
                          <h3>DETALLES DEL APARTADO</h3>
                        </div>
                        <div className="form-input-group">
                          <User className="input-icon" size={18} style={{ top: '13px' }} aria-hidden="true" />
                          <label htmlFor="checkout-event-name-input" className="sr-only">Nombre del Cumpleañero u Ocasión</label>
                          <input 
                            id="checkout-event-name-input"
                            type="text" 
                            placeholder="Nombre del Cumpleañero u Ocasión" 
                            aria-label="Nombre del Cumpleañero u Ocasión"
                            required 
                            value={layawayInfo.eventName} 
                            onChange={e => setLayawayInfo({ ...layawayInfo, eventName: e.target.value })} 
                          />
                        </div>
                        <div className="form-input-group" style={{ display: 'block' }}>
                          <label htmlFor="checkout-event-date-input" className="input-helper-text" style={{ marginBottom: '8px', marginLeft: '0', display: 'block', fontWeight: 600, fontSize: '0.85rem', color: '#4A5568' }}>Fecha de la Fiesta / Evento</label>
                          <input 
                            id="checkout-event-date-input"
                            type="date" 
                            aria-label="Fecha de la Fiesta o Evento"
                            required 
                            value={layawayInfo.eventDate} 
                            onChange={e => setLayawayInfo({ ...layawayInfo, eventDate: e.target.value })} 
                            style={{ width: '100%', padding: '10px 14px', border: '1.5px solid #cbd5e1', borderRadius: '12px', boxSizing: 'border-box' }}
                          />
                        </div>
                      </div>
                    ) : (
                      <>
                        {(!hasLayawayGifts || deliveryOption === 'standard') && (
                          <div className="form-section">
                            <div className="section-header-simple">
                              <MapPin size={14} aria-hidden="true" />
                              <h3>DETALLES DE ENVÍO</h3>
                            </div>
                            <div className="form-row-nested location-row">
                              <div className="form-input-group">
                                <MapPin className="input-icon" size={18} aria-hidden="true" />
                                <label htmlFor="checkout-department-select" className="sr-only">Departamento de entrega</label>
                                <select 
                                  id="checkout-department-select"
                                  className="ellipsis-select" 
                                  aria-label="Departamento de entrega"
                                  required 
                                  value={customerInfo.department} 
                                  onChange={e => setCustomerInfo({ ...customerInfo, department: e.target.value, municipality: '' })}
                                >
                                  <option value="" disabled>Departamento</option>
                                  {Object.keys(hondurasLocations).sort().map(dept => <option key={dept} value={dept}>{dept}</option>)}
                                </select>
                              </div>
                              <div className="form-input-group">
                                <MapPin className="input-icon" size={18} aria-hidden="true" />
                                <label htmlFor="checkout-municipality-select" className="sr-only">Municipio de entrega</label>
                                <select 
                                  id="checkout-municipality-select"
                                  className="ellipsis-select" 
                                  aria-label="Municipio de entrega"
                                  required 
                                  onChange={e => {
                                    const newMuni = e.target.value;
                                    setCustomerInfo({ ...customerInfo, municipality: newMuni });
                                  }} 
                                  disabled={!customerInfo.department} 
                                  value={customerInfo.municipality}
                                >
                                  <option value="" disabled>Municipio</option>
                                  {customerInfo.department && hondurasLocations[customerInfo.department].sort().map(muni => <option key={muni} value={muni}>{muni}</option>)}
                                </select>
                              </div>
                            </div>
                            
                            {!isPickUp && (
                              <div className="form-input-group">
                                <label htmlFor="checkout-address-input" className="input-helper-text" style={{ marginBottom: '8px', marginLeft: '0', display: 'block' }}>Dirección Completa</label>
                                <MapPin className="input-icon" size={18} style={{ top: '45px', transform: 'none' }} aria-hidden="true" />
                                <textarea 
                                  id="checkout-address-input"
                                  placeholder="Punto de referencia o dirección exacta..." 
                                  aria-label="Dirección completa o punto de referencia"
                                  required 
                                  rows="2" 
                                  value={customerInfo.address} 
                                  onChange={e => setCustomerInfo({ ...customerInfo, address: e.target.value })} 
                                  style={{ paddingTop: '16px' }} 
                                />
                              </div>
                            )}

                            <div className="form-input-group">
                              <Truck className="input-icon" size={18} aria-hidden="true" />
                              <label htmlFor="checkout-delivery-select" className="sr-only">Método de entrega</label>
                              <select 
                                id="checkout-delivery-select"
                                aria-label="Método de entrega"
                                required 
                                value={deliveryMethodId} 
                                onChange={e => setDeliveryMethodId(e.target.value)}
                              >
                                <option value="" disabled>Método de entrega...</option>
                                {filteredDeliveryMethods.length === 0 ? (
                                  <option value="" disabled>No hay envíos disponibles para esta zona</option>
                                ) : (
                                  filteredDeliveryMethods.map(m => (
                                    <option key={m.id} value={m.id}>
                                      {m.name} {Number(m.cost) > 0 ? `(+ L. ${Number(m.cost).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })})` : '(Gratis)'}
                                    </option>
                                  ))
                                )}
                              </select>
                            </div>
                          </div>
                        )}

                        <div className="form-section">
                          <div className="section-header-simple">
                            <CreditCard size={14} aria-hidden="true" />
                            <h3>MÉTODO DE PAGO</h3>
                          </div>
                          <div className="form-input-group">
                            <CreditCard className="input-icon" size={18} aria-hidden="true" />
                            <label htmlFor="checkout-payment-select" className="sr-only">Método de pago</label>
                            <select 
                              id="checkout-payment-select"
                              aria-label="Método de pago"
                              required 
                              value={paymentMethod} 
                              onChange={e => setPaymentMethod(e.target.value)}
                            >
                              <option value="" disabled>Método de pago...</option>
                              {availableMethods.length === 0 ? (
                                <option value="" disabled>No hay métodos de pago configurados</option>
                              ) : (
                                availableMethods.map(m => <option key={m.id} value={m.name}>{m.name}</option>)
                              )}
                            </select>
                          </div>
                        </div>
                      </>
                    )}
                  </form>
                </div>
              </div>
            </>
          )}
        </div>
        {cart.length > 0 && !orderComplete && (
          <div className="modal-footer checkout-summary-footer">
            <div className="summary-line">
              <span>Subtotal</span>
              <span>L. {cartSubtotal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
            </div>
            {!isLayawayMode && appliedCoupon && (
              <div className="summary-line discount">
                <span>Cupón ({appliedCoupon.code})</span>
                <span>- L. {cartDiscountAmount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
              </div>
            )}
            {!isLayawayMode && selectedDelivery && (
              <div className="summary-line">
                <span>Envío</span>
                <span>{deliveryCostUI > 0 ? `L. ${deliveryCostUI.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : 'Gratis'}</span>
              </div>
            )}
            <div className="summary-line total-line">
              <span>{isLayawayMode ? 'Total a Reservar' : 'Total de Compra'}</span>
              <span className="summary-total-value">
                {isLayawayMode
                  ? formatHnlCurrency(cartSubtotal)
                  : formatHnlCurrency(cartTotalAmount)
                }
              </span>
            </div>

            <button 
              type="submit" 
              form="checkout-form-data" 
              className="confirm-order-btn" 
              disabled={isSubmitting}
              style={isSubmitting ? { pointerEvents: 'none' } : {}}
            >
              {isSubmitting ? (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <div className="spinner"></div>
                  Procesando...
                </div>
              ) : (isLayawayMode ? 'Confirmar Apartado' : 'Confirmar Pedido')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export default CheckoutModal;

