/* global process */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildProductCanonicalUrl,
  buildProductJsonLd,
  buildSitemapXml,
  escapeXml,
  serializeJsonLdSafe,
} from '../seoHelpers.js';

describe('Misión 19: SEO, Sitemap XML, JSON-LD y Aislamiento QA (noindex)', () => {
  const appRoot = process.cwd();

  it('1. buildSitemapXml excluye productos ocultos, agotados, eliminados, duplicados e IDs con parámetros o rutas privadas', () => {
    const fixtures = [
      { id: 'prod-visible-1', stock: 5, isHidden: false, created_at: '2026-12-20T12:00:00Z' },
      { id: 'prod-visible-1', stock: 5, isHidden: false, created_at: '2026-12-20T12:00:00Z' }, // duplicado
      { id: 'prod-agotado', stock: 0, isHidden: false },
      { id: 'prod-oculto', stock: 10, isHidden: true },
      { id: 'prod-borrado', stock: 10, deleted: true },
      { id: '../admin?token=secret', stock: 10, isHidden: false },
      { id: 'prod-2_ok', stock: 2, isHidden: false, created_at: '2026-12-31T08:00:00Z' },
    ];

    const { xml, urlCount, productCount } = buildSitemapXml(fixtures);
    assert.equal(productCount, 2);
    assert.equal(urlCount, 3); // '/' + 2 productos válidos únicos
    assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
    assert.ok(xml.includes('<loc>https://joababyshophn.com/producto/prod-visible-1</loc>'));
    assert.ok(xml.includes('<loc>https://joababyshophn.com/producto/prod-2_ok</loc>'));
    assert.ok(!xml.includes('prod-agotado'));
    assert.ok(!xml.includes('prod-oculto'));
    assert.ok(!xml.includes('prod-borrado'));
    assert.ok(!xml.includes('/admin'));
    assert.ok(!xml.includes('token=secret'));
  });

  it('2. buildProductJsonLd y serializeJsonLdSafe usan HNL, precio vigente, stock real, sin priceValidUntil vencido y escapan </script>', () => {
    const visibleDiscount = buildProductJsonLd({
      id: 'sku-001',
      sku: '00123',
      name: 'Sonajero "Bebé" </script><img src=x>',
      brand: 'Joa & Co',
      sellingPrice: 300,
      discountPrice: 249.5,
      stock: 4,
    });

    assert.equal(visibleDiscount.offers.priceCurrency, 'HNL');
    assert.equal(visibleDiscount.offers.price, 249.5);
    assert.equal(visibleDiscount.offers.availability, 'https://schema.org/InStock');
    assert.equal(visibleDiscount.offers.priceValidUntil, undefined, 'No debe inventar ni publicar fechas vencidas');
    assert.equal(visibleDiscount.aggregateRating, undefined, 'No debe inventar valoraciones');
    assert.equal(visibleDiscount.offers.url, buildProductCanonicalUrl('sku-001'));

    const serialized = serializeJsonLdSafe(visibleDiscount);
    assert.ok(!serialized.includes('</script>'), 'Debe escapar < para impedir ruptura de bloque script');
    assert.ok(serialized.includes('\\u003c/script\\u003e'));

    const outOfStock = buildProductJsonLd({ id: 'sku-002', name: 'Agotado', sellingPrice: 150, stock: 0 });
    assert.equal(outOfStock.offers.availability, 'https://schema.org/OutOfStock');
    assert.equal(outOfStock.offers.price, 150);
  });

  it('3. escapeXml protege caracteres especiales XML', () => {
    assert.equal(escapeXml('A & B <C> "D" \'E\''), 'A &amp; B &lt;C&gt; &quot;D&quot; &apos;E&apos;');
  });

  it('4. generate-sitemap.js no tiene fallback hardcoded a Supabase de producción', () => {
    const genSrc = fs.readFileSync(path.join(appRoot, 'scripts/generate-sitemap.js'), 'utf8');
    assert.ok(!genSrc.includes('yzzxqwqmxpmqododtsie.supabase.co'), 'No debe tener URL hardcoded de producción');
  });

  it('5. robots.txt protege rutas privadas y build-qa.mjs fuerza noindex y Disallow:/ solo en QA', () => {
    const robots = fs.readFileSync(path.join(appRoot, 'public/robots.txt'), 'utf8');
    for (const dis of ['/admin', '/login', '/reset-password', '/mfa-setup', '/apartado/', '/orders', '/customers', '/settings']) {
      assert.ok(robots.includes(`Disallow: ${dis}`), `robots.txt debe bloquear ${dis}`);
    }
    assert.ok(robots.includes('Allow: /'), 'robots.txt de producción debe permitir la tienda pública');

    const buildQa = fs.readFileSync(path.join(appRoot, 'scripts/build-qa.mjs'), 'utf8');
    assert.ok(buildQa.includes('noindex,nofollow'), 'build-qa.mjs debe inyectar noindex,nofollow en QA');
    assert.ok(buildQa.includes("User-agent: *\\nDisallow: /\\n"), 'build-qa.mjs debe escribir robots.txt restrictivo en QA');
  });
});
