import React from 'react'
import {createRoot} from 'react-dom/client'
import {MemoryRouter} from 'react-router-dom'
import Settings from './src/pages/Settings'
import Footer from './src/components/Footer'
import {ProductsTable} from './src/components/ProductsTable'
import {ProductGrid} from './src/components/ProductGrid'
import {FavoritesProvider} from './src/contexts/FavoritesContext'
import './src/index.css'
import './src/pages/Products.css'
import './src/pages/Storefront.css'
import './src/layouts/PublicLayout.css'

const rows = ['Colección infantil', 'Regalo de bienvenida'].map((name, i) => ({
  id: i + 1, sku: 'TEST-0' + (i + 1), name, section: 'BEBÉ', sellingPrice: 350 + i * 50,
  costPrice: 200, stock: 10, imageUrl: location.origin + (i ? '/og-image.jpg' : '/hero.webp')
}))
const view = location.search.slice(1)
const demo = () => alert('Acción de demostración. No se guardan datos.')
function Demo() {
  return <main style={{ padding: 16 }}>
    <aside style={{ marginBottom: 20, fontSize: 14 }}>
      <strong>JBS · Pruebas visuales</strong>
      <p>Datos ficticios. Los cambios se pierden al recargar.</p>
      <nav style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
        <a href="?catalog">Catálogo</a><a href="?table">Productos</a><a href="?settings">Secciones</a>
      </nav>
    </aside>
    {view === 'settings' ? <Settings/> : view === 'table' ?
      <ProductsTable filteredProducts={rows} paginatedProducts={rows} getCategoryName={() => 'Regalos'}
        handleToggleBadge={demo} handleOpenModal={demo} handleDuplicateProduct={demo} handleDelete={demo}/> :
      <FavoritesProvider><div className="storefront">
        <ProductGrid products={rows} priorityCount={1} onSelect={demo} onWhatsApp={demo} onAddToCart={demo} onShare={demo}/>
        <div inert><Footer storeInfo={{ phone: '00000000', instagram_url: 'https://instagram.com/ejemplo' }}/></div>
      </div></FavoritesProvider>}
  </main>
}
createRoot(document.querySelector('#root')).render(<MemoryRouter><Demo/></MemoryRouter>)
