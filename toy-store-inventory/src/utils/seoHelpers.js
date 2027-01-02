/**
 * Utilidades puras de SEO, JSON-LD (Product/Offer) y generación segura de sitemap.xml
 * para JOA BABY SHOP.
 */

export const DEFAULT_SITE_URL = 'https://joababyshophn.com';

const SAFE_PRODUCT_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function serializeJsonLdSafe(data) {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function buildProductCanonicalUrl(productId, siteUrl = DEFAULT_SITE_URL) {
  const base = String(siteUrl || DEFAULT_SITE_URL).replace(/\/+$/, '');
  return `${base}/producto/${encodeURIComponent(String(productId || '').trim())}`;
}

export function getEffectiveSeoPrice(product) {
  const disc = Number(product?.discountPrice);
  if (Number.isFinite(disc) && disc > 0) return disc;
  const sell = Number(product?.sellingPrice);
  return Number.isFinite(sell) && sell >= 0 ? sell : 0;
}

export function buildProductJsonLd(product, { siteUrl = DEFAULT_SITE_URL } = {}) {
  const base = String(siteUrl || DEFAULT_SITE_URL).replace(/\/+$/, '');
  const productImage =
    product?.imageUrl ||
    (Array.isArray(product?.images) && product.images[0]) ||
    `${base}/og-image.jpg`;
  const effectivePrice = getEffectiveSeoPrice(product);
  const inStock = Number(product?.stock || 0) > 0;

  return {
    '@context': 'https://schema.org/',
    '@type': 'Product',
    name: String(product?.name || 'Producto').trim(),
    image: [productImage],
    description:
      String(product?.description || '').trim() ||
      `Compra ${String(product?.name || 'este producto').trim()} en Joa Baby Shop. Juguetería y accesorios para bebés en Honduras.`,
    sku: String(product?.sku || product?.id || '').trim(),
    brand: {
      '@type': 'Brand',
      name: String(product?.brand || 'Joa Baby Shop').trim(),
    },
    offers: {
      '@type': 'Offer',
      url: buildProductCanonicalUrl(product?.id, base),
      priceCurrency: 'HNL',
      price: Number(effectivePrice.toFixed(2)),
      availability: inStock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
      itemCondition: 'https://schema.org/NewCondition',
      seller: {
        '@type': 'Organization',
        name: 'Joa Baby Shop',
      },
    },
  };
}

export function buildSitemapXml(products = [], { siteUrl = DEFAULT_SITE_URL } = {}) {
  const base = String(siteUrl || DEFAULT_SITE_URL).replace(/\/+$/, '');
  const staticRoutes = [{ url: '/', changefreq: 'daily', priority: '1.0' }];
  const seenIds = new Set();
  const productRoutes = [];

  for (const p of Array.isArray(products) ? products : []) {
    if (!p || p.isHidden === true || p.deleted === true) continue;
    if (Number(p.stock || 0) <= 0) continue;
    const rawId = String(p.id || '').trim();
    if (!rawId || !SAFE_PRODUCT_ID_RE.test(rawId) || seenIds.has(rawId)) continue;
    seenIds.add(rawId);

    const parsedDate = p.created_at ? new Date(p.created_at) : null;
    const lastmod =
      parsedDate && !Number.isNaN(parsedDate.getTime())
        ? parsedDate.toISOString().split('T')[0]
        : null;

    productRoutes.push({
      url: `/producto/${encodeURIComponent(rawId)}`,
      lastmod,
      changefreq: 'weekly',
      priority: '0.8',
    });
  }

  const allRoutes = [...staticRoutes, ...productRoutes];
  const entries = allRoutes
    .map((route) => {
      const loc = escapeXml(`${base}${route.url}`);
      return `  <url>\n    <loc>${loc}</loc>${route.lastmod ? `\n    <lastmod>${escapeXml(route.lastmod)}</lastmod>` : ''}\n    <changefreq>${escapeXml(route.changefreq)}</changefreq>\n    <priority>${escapeXml(route.priority)}</priority>\n  </url>`;
    })
    .join('\n');

  return {
    xml: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`,
    urlCount: allRoutes.length,
    productCount: productRoutes.length,
  };
}
