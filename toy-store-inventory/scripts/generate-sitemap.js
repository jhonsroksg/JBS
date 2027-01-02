import { createClient } from '@supabase/supabase-js';
import fs from 'fs';
import path from 'path';
import process from 'node:process';
import { fileURLToPath } from 'url';
import { buildSitemapXml, DEFAULT_SITE_URL } from '../src/utils/seoHelpers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

function loadEnv() {
  const envPath = path.join(rootDir, '.env');
  if (!fs.existsSync(envPath)) return {};
  const content = fs.readFileSync(envPath, 'utf8');
  const env = {};
  content.split('\n').forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const idx = trimmed.indexOf('=');
    if (idx !== -1) {
      const key = trimmed.slice(0, idx).trim();
      const val = trimmed.slice(idx + 1).trim().replace(/^["'](.*)["']$/, '$1');
      env[key] = val;
    }
  });
  return env;
}

const env = { ...loadEnv(), ...process.env };
// Nunca recurrir a una URL de producción hardcoded por defecto
const supabaseUrl = env.VITE_SUPABASE_URL || '';
const supabaseKey = env.VITE_SUPABASE_ANON_KEY || '';
const siteUrl = env.SITE_URL || DEFAULT_SITE_URL;
const allowNetwork = env.SITEMAP_OFFLINE !== 'true';

export async function fetchProducts(client) {
  const products = [];
  let total;
  do {
    const offset = products.length;
    const { data, error, count } = await client
      .from('products_public')
      .select('id, created_at, stock', { count: 'exact' })
      .gt('stock', 0)
      .order('id')
      .range(offset, offset + 499);

    if (error) throw new Error(error.message);
    if (!Array.isArray(data) || !Number.isSafeInteger(count) || count < 0 ||
        (total !== undefined && total !== count) || offset + data.length > count ||
        (!data.length && offset < count)) {
      throw new Error('Respuesta incompleta o catálogo modificado durante la consulta');
    }
    total = count;
    products.push(...data);
  } while (products.length < total);
  return products;
}

async function generateSitemap() {
  if (allowNetwork && (!supabaseUrl || !supabaseKey)) {
    throw new Error('Faltan credenciales de Supabase. Para pruebas sin red usa SITEMAP_OFFLINE=true.');
  }
  const products = allowNetwork ? await fetchProducts(createClient(supabaseUrl, supabaseKey)) : [];
  const { xml, urlCount, productCount } = buildSitemapXml(products, { siteUrl });
  if (productCount !== products.length) throw new Error('Productos duplicados o inválidos');
  const outputPath = path.join(rootDir, 'public', 'sitemap.xml');
  fs.writeFileSync(outputPath, xml, 'utf8');
  console.log(`[Sitemap Generator] sitemap.xml escrito (${urlCount} URLs totales, ${productCount} productos activos).`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  generateSitemap().catch(error => {
    console.error('[Sitemap Generator]', error.message);
    process.exitCode = 1;
  });
}
