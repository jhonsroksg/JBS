import React, { useEffect, useRef } from 'react';
import { X, ShoppingBag, Trash2, Plus, Minus, ArrowRight } from 'lucide-react';
import { getOptimizedSupabaseUrl } from './OptimizedImage';
import { useCart } from '../contexts/CartContext';
import { trackAddToCart } from '../utils/metaPixel';
import './CartSidebar.css';

const CartSidebar = ({ isOpen, onClose, onCheckout }) => {
  const {
    cart,
    isLayawayMode,
    toggleLayawayMode,
    updateQuantity,
    removeItem,
    clearCart,
    subtotal,
    syncCartWithServer,
    isRecoveredCart,
    dismissRecoveredCartNotice
  } = useCart();

  const prevCartRef = useRef(cart);

  // Capturar adición de nuevos productos al carrito (Meta Pixel AddToCart)
  useEffect(() => {
    try {
      const prevCart = prevCartRef.current || [];
      if (cart.length > prevCart.length) {
        // Encontrar los nuevos items incorporados
        const newItems = cart.filter(curr => !prevCart.some(p => (p.product?.id || p.id) === (curr.product?.id || curr.id)));
        newItems.forEach(item => {
          if (item?.product) {
            trackAddToCart(item.product, item.quantity || 1);
          }
        });
      }
    } catch (pixelErr) {
      console.warn('[Analytics] Error tracking AddToCart en CartSidebar:', pixelErr?.message || pixelErr);
    } finally {
      prevCartRef.current = cart;
    }
  }, [cart]);

  const handleIncreaseQuantity = (item, index) => {
    try {
      if (item?.product) {
        trackAddToCart(item.product, 1);
      }
    } catch (pixelErr) {
      console.warn('[Analytics] Error tracking AddToCart al incrementar:', pixelErr?.message || pixelErr);
    }
    updateQuantity(index, 1);
  };

  useEffect(() => {
    if (isOpen) {
      syncCartWithServer?.({ notifyUser: true });
      // Solo bloquear scroll en móviles (< 1024px)
      if (window.innerWidth < 1024) {
        document.body.style.overflow = 'hidden';
      }
    } else {
      document.body.style.overflow = 'unset';
    }
    
    // Al desmontar o cerrar, siempre restaurar scroll
    return () => {
      document.body.style.overflow = 'unset';
    };
  }, [isOpen, syncCartWithServer]);

  const hasLayawayGifts = cart.some(item => item.isLayawayItem);
  const isGuestMode = hasLayawayGifts || window.location.pathname.startsWith('/apartado/');

  return (
    <div className={`cart-sidebar-overlay ${isOpen ? 'open' : ''}`} onClick={onClose}>
      <div className="cart-sidebar" onClick={e => e.stopPropagation()}>
        <div className="cart-sidebar-header">
          <h2><ShoppingBag size={20} aria-hidden="true" /> {isGuestMode ? 'Tus Regalos' : (isLayawayMode ? 'Tu Lista de Apartado' : 'Tu Carrito')}</h2>
          <button className="btn-close-sidebar" onClick={onClose} aria-label="Cerrar carrito de compras">
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        <div className="cart-sidebar-items">
          {isRecoveredCart && cart.length > 0 && (
            <div
              role="status"
              style={{
                background: '#f0fdfa',
                border: '1px solid #99f6e4',
                borderRadius: '10px',
                padding: '10px 12px',
                marginBottom: '12px',
                fontSize: '0.84rem',
                color: '#115e59',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px'
              }}
            >
              <span>Conservamos tu carrito en este dispositivo (caduca en 7 días).</span>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => clearCart(false)}
                  style={{
                    background: 'transparent',
                    border: '1px solid #0f766e',
                    color: '#0f766e',
                    borderRadius: '6px',
                    padding: '4px 10px',
                    fontSize: '0.8rem',
                    fontWeight: 600,
                    cursor: 'pointer'
                  }}
                >
                  Vaciar carrito
                </button>
                <button
                  type="button"
                  onClick={dismissRecoveredCartNotice}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: '#115e59',
                    padding: '4px 6px',
                    fontSize: '0.8rem',
                    cursor: 'pointer',
                    textDecoration: 'underline'
                  }}
                >
                  Mantener
                </button>
              </div>
            </div>
          )}
          {cart.length === 0 ? (
            <div className="sidebar-empty">
              <div className="sidebar-empty-icon" aria-hidden="true">🛍️</div>
              <p>{isGuestMode ? 'Tu lista de regalos está vacía.' : (isLayawayMode ? 'Tu lista de apartado está vacía.' : 'Tu carrito está vacío.')}</p>
              <button className="btn-continue-shopping" onClick={onClose} aria-label="Continuar comprando en la tienda">Continuar Comprando</button>
            </div>
          ) : (
            cart.map((item, index) => (
              <div key={item.product.id} className="cart-sidebar-item">
                <img src={getOptimizedSupabaseUrl(item.product.imageUrl, 150, 70, 'webp')} alt={item.product.name} className="sidebar-item-img" loading="lazy" decoding="async" />
                <div className="sidebar-item-info">
                  <h3 className="sidebar-item-name">{item.product.name}</h3>
                  <div className="sidebar-item-price">
                    L. {Number(item.product.discountPrice || item.product.sellingPrice).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </div>
                  <div className="sidebar-item-actions">
                    <div className="sidebar-qty-controls">
                      <button onClick={() => updateQuantity(index, -1)} disabled={item.quantity <= 1} aria-label={`Disminuir cantidad de ${item.product.name}`}><Minus size={14} aria-hidden="true" /></button>
                      <span>{item.quantity}</span>
                      <button onClick={() => handleIncreaseQuantity(item, index)} aria-label={`Aumentar cantidad de ${item.product.name}`}><Plus size={14} aria-hidden="true" /></button>
                    </div>
                    <button className="btn-remove-sidebar" onClick={() => removeItem(index)} aria-label={`Eliminar ${item.product.name} del carrito`}>
                      <Trash2 size={16} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        {cart.length > 0 && (
          <div className="cart-sidebar-footer">
            <div className="sidebar-subtotal">
              <span>Subtotal:</span>
              <span>L. {subtotal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
            </div>

            {!isGuestMode && (
              <div className="sidebar-layaway-toggle">
                <label className="layaway-switch-label">
                  <span>Crear como Apartado / Fiesta</span>
                  <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                    <input 
                      type="checkbox" 
                      checked={isLayawayMode} 
                      onChange={toggleLayawayMode} 
                      className="layaway-switch-input"
                      aria-label="Crear pedido como apartado o lista de fiesta"
                    />
                    <span className="layaway-switch-slider"></span>
                  </div>
                </label>
              </div>
            )}

            <button className="btn-checkout-sidebar" onClick={() => { onCheckout(); onClose(); }} aria-label={isGuestMode ? 'Finalizar compra de regalo' : (isLayawayMode ? 'Crear lista de apartado' : 'Finalizar compra')}>
              {isGuestMode ? 'Finalizar Compra de Regalo' : (isLayawayMode ? 'Crear Lista de Apartado' : 'Finalizar Compra')} <ArrowRight size={20} aria-hidden="true" />
            </button>
            <button className="btn-continue-shopping" onClick={onClose}>
              Seguir Comprando
            </button>
            <button
              type="button"
              onClick={() => clearCart(false)}
              aria-label="Vaciar carrito local"
              style={{
                marginTop: '6px',
                background: 'transparent',
                border: 'none',
                color: '#64748b',
                fontSize: '0.84rem',
                cursor: 'pointer',
                textDecoration: 'underline',
                width: '100%',
                padding: '6px 0'
              }}
            >
              Vaciar carrito
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export default CartSidebar;
