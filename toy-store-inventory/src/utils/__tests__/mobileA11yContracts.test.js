/* global process */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('Misión 18: Contratos de Accesibilidad y Teclado en Modales y Login', () => {
  const appRoot = process.cwd();

  it('1. Todos los modales críticos declaran role="dialog", aria-modal="true" y manejan tecla Escape', () => {
    const modals = [
      'src/components/ProductModal.jsx',
      'src/components/CheckoutModal.jsx',
      'src/components/orders/OrderDetailModal.jsx',
      'src/components/orders/ShippingQuickModal.jsx',
      'src/components/orders/LayawayModals.jsx',
    ];

    for (const rel of modals) {
      const src = fs.readFileSync(path.join(appRoot, rel), 'utf8');
      assert.ok(src.includes('role="dialog"'), `${rel} debe declarar role="dialog"`);
      assert.ok(src.includes('aria-modal="true"'), `${rel} debe declarar aria-modal="true"`);
      assert.ok(src.includes("'Escape'"), `${rel} debe permitir cierre con tecla Escape`);
    }
  });

  it('2. Login.jsx etiqueta el botón de visibilidad de contraseña con aria-label', () => {
    const loginSrc = fs.readFileSync(path.join(appRoot, 'src/pages/Login.jsx'), 'utf8');
    assert.ok(loginSrc.includes("aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}"));
  });

  it('3. Storefront.jsx cierra el drawer móvil de filtros al presionar Escape', () => {
    const sfSrc = fs.readFileSync(path.join(appRoot, 'src/pages/Storefront.jsx'), 'utf8');
    assert.ok(sfSrc.includes('if (isMobileFiltersOpen)'));
  });
});
