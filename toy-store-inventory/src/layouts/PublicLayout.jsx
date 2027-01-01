import React, { useState, useEffect } from 'react';
import { Outlet, Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../hooks/useToast';
import { LogOut, ShoppingCart, X } from 'lucide-react';
import { db, layawayRepository } from '../services/db';
import { useCart } from '../contexts/CartContext';
import './PublicLayout.css';
import Footer from '../components/Footer';
import CartSidebar from '../components/CartSidebar';
import SectionNavBar from '../components/SectionNavBar';

const CheckoutModal = React.lazy(() => import('../components/CheckoutModal'));

const PublicLayout = () => {
  const { user, signOutHere } = useAuth();
  const { showToast } = useToast();
  const [signingOut, setSigningOut] = useState(false);

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      const confirmed = await signOutHere();
      navigate('/', { replace: true });
      if (confirmed) showToast('Sesión cerrada en este dispositivo.', 'success');
      else showToast('Sesión cerrada en este navegador. El servidor no confirmó la revocación.', 'error');
    } catch {
      showToast('No se pudo cerrar la sesión. Revisa tu conexión e inténtalo de nuevo.', 'error');
    } finally {
      setSigningOut(false);
    }
  };

  const { itemCount, isLayawayMode, setIsLayawayMode } = useCart();
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [storeInfo, setStoreInfo] = useState({ name: 'Joa Baby Shop' });
  
  // Estados para apartados
  const [isLayawayModalOpen, setIsLayawayModalOpen] = useState(false);
  const [searchCode, setSearchCode] = useState('');
  const [searchError, setSearchError] = useState('');
  const [isSearching, setIsSearching] = useState(false);

  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const rawSection = searchParams.get('section');

  // Sincronización del tema dinámico por sección en la raíz <html> (solo ámbito público)
  useEffect(() => {
    if (!rawSection || rawSection === 'all' || rawSection.toUpperCase() === 'TODOS') {
      document.documentElement.removeAttribute('data-section');
      return;
    }

    // Normalizar nombres (ej. PAPÁ/PAPA -> papa, MAMÁ/MAMA -> mama, BEBÉ/BEBE -> bebe)
    const normalized = rawSection
      .trim()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();

    if (normalized) {
      document.documentElement.setAttribute('data-section', normalized);
    } else {
      document.documentElement.removeAttribute('data-section');
    }

    return () => {
      // Limpiar al salir o desmontar para no afectar rutas administrativas ni login
      document.documentElement.removeAttribute('data-section');
    };
  }, [rawSection]);

  useEffect(() => {
    // Al añadir un producto o abrir el carrito, mostramos la barra lateral
    const openSidebar = () => setIsSidebarOpen(true);
    window.addEventListener('open_cart', openSidebar);

    const loadStoreInfo = async ({ forceRefresh = false } = {}) => {
      const info = await db.getStoreInfo({ forceRefresh });
      if (info) setStoreInfo(info);
    };
    loadStoreInfo();

    const handleUpdated = () => loadStoreInfo({ forceRefresh: true });
    window.addEventListener('store_info_updated', handleUpdated);

    return () => {
      window.removeEventListener('open_cart', openSidebar);
      window.removeEventListener('store_info_updated', handleUpdated);
    };
  }, []);

  const enableLayawayMode = () => {
    setIsLayawayMode(true);
    setIsLayawayModalOpen(false);
  };

  const disableLayawayMode = () => {
    setIsLayawayMode(false);
  };

  const handleSearchCode = async (e) => {
    e.preventDefault();
    const code = searchCode.trim().toUpperCase();
    if (!code) return;
    
    setIsSearching(true);
    setSearchError('');
    
    try {
      const data = await layawayRepository.getPublicByCode(code);

      if (!data) {
        setSearchError('El código de apartado no existe o ha expirado.');
      } else if (data.status !== 'active') {
        setSearchError('Este apartado ya no está activo.');
      } else {
        setIsLayawayModalOpen(false);
        setSearchCode('');
        navigate(`/apartado/${data.code}`);
      }
    } catch (err) {
      console.error('Error buscando apartado:', err);
      setSearchError('Error al consultar código. Intenta de nuevo.');
    } finally {
      setIsSearching(false);
    }
  };

  return (
    <div className={`store-container ${isSidebarOpen ? 'cart-open' : ''}`}>
      {isLayawayMode && (
        <div className="layaway-banner-indicator">
          <span>🎉 Modo Lista de Regalos / Apartado Activo</span>
          <button onClick={disableLayawayMode} className="btn-exit-layaway">
            Desactivar
          </button>
        </div>
      )}
      
      <header className="store-header glass-panel">
        <div className="store-brand">
          <Link to="/" aria-label={`Ir al inicio de ${storeInfo.name}`}>
            <span className="store-brand-title">{storeInfo.name}</span>
          </Link>
        </div>
        <nav className="store-nav" aria-label="Navegación principal">
          <Link to="/" className="store-link">Tienda</Link>
        </nav>
        <div className="store-actions">
          {user && (
            <button type="button" className="store-signout" onClick={handleSignOut}
              disabled={signingOut} aria-label="Cerrar sesión" title="Cerrar sesión en este dispositivo">
              <LogOut size={19} aria-hidden="true" />
              <span>{signingOut ? 'Cerrando…' : 'Cerrar sesión'}</span>
            </button>
          )}
          <button className="cart-btn" id="open-cart-btn" onClick={() => setIsSidebarOpen(true)} aria-label="Abrir carrito de compras">
            <ShoppingCart className="cart-icon" aria-hidden="true" />
            {itemCount > 0 && <span className="cart-badge" id="cart-badge-count">{itemCount}</span>}
          </button>
        </div>
      </header>
      <SectionNavBar onOpenLayawayModal={() => setIsLayawayModalOpen(true)} />
      
      <main className="store-main">
        <Outlet />
      </main>
      <Footer storeInfo={storeInfo} />
      
      <CartSidebar 
        isOpen={isSidebarOpen} 
        onClose={() => setIsSidebarOpen(false)} 
        onCheckout={() => setIsCartOpen(true)} 
      />
      {isCartOpen && (
        <React.Suspense fallback={null}>
          <CheckoutModal isOpen={isCartOpen} onClose={() => setIsCartOpen(false)} />
        </React.Suspense>
      )}

      {/* Modal de Apartados */}
      {isLayawayModalOpen && (
        <div className="layaway-modal-overlay" onClick={() => setIsLayawayModalOpen(false)}>
          <div className="layaway-modal-content" onClick={e => e.stopPropagation()}>
            <div className="layaway-modal-header">
              <h2>Apartados para Fiestas</h2>
              <button className="btn-close-modal" onClick={() => setIsLayawayModalOpen(false)} aria-label="Cerrar ventana de apartados">
                <X size={20} aria-hidden="true" />
              </button>
            </div>
            
            <div className="layaway-modal-body">
              <div className="layaway-option-card">
                <h3>Crear mi lista de Apartados / Cumpleaños</h3>
                <p>Reserva los juguetes para tu fiesta y comparte el código con tus invitados.</p>
                <button className="btn-action-primary" onClick={enableLayawayMode}>
                  Crear Nueva Lista
                </button>
              </div>
              
              <div className="layaway-modal-divider">
                <span>o</span>
              </div>

              <div className="layaway-option-card">
                <h3>Buscar lista con código de invitado</h3>
                <p>¿Fuiste invitado a un cumpleaños? Ingresa el código para ver los juguetes elegidos.</p>
                <form onSubmit={handleSearchCode} className="layaway-search-form">
                  <label htmlFor="layaway-search-input" className="sr-only">Código de apartado</label>
                  <input 
                    id="layaway-search-input"
                    type="text" 
                    placeholder="Ej. AP-1001" 
                    value={searchCode}
                    onChange={e => setSearchCode(e.target.value)}
                    className="layaway-input"
                    aria-label="Código de apartado"
                  />
                  <button type="submit" className="btn-action-secondary" disabled={isSearching}>
                    {isSearching ? 'Buscando...' : 'Buscar Lista'}
                  </button>
                </form>
                {searchError && <p className="layaway-search-error">{searchError}</p>}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default PublicLayout;
