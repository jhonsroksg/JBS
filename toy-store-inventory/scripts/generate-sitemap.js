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

async function generateSitemap() {
  console.log('[Sitemap Generator] Generando sitemap.xml para JOA Baby Shop...');
  let products = [];

  if (allowNetwork && supabaseUrl && supabaseKey) {
    try {
      const supabase = createClient(supabaseUrl, supabaseKey);
      const { data, error } = await supabase
        .from('products_public')
        .select('id, name, created_at, stock, isHidden')
        .gt('stock', 0);

      if (error) {
        console.warn('[Sitemap Generator] Error consultando productos:', error.message);
      } else if (Array.isArray(data)) {
        products = data;
      }
    } catch (err) {
      console.warn('[Sitemap Generator] Excepción consultando Supabase:', err.message);
    }
  } else {
    console.log('[Sitemap Generator] Modo sin red o sin credenciales explícitas; generando solo rutas estáticas.');
  }

  const { xml, urlCount, productCount } = buildSitemapXml(products, { siteUrl });
  const outputPath = path.join(rootDir, 'public', 'sitemap.xml');
  fs.writeFileSync(outputPath, xml, 'utf8');
  console.log(`[Sitemap Generator] sitemap.xml escrito (${urlCount} URLs totales, ${productCount} productos activos).`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  generateSitemap();
}
