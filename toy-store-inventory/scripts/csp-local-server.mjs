import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { buildCspPolicy, sanitizeCspReport } from '../src/utils/cspPolicy.js';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

/**
 * Crea un servidor HTTP local que reproduce las cabeceras de seguridad
 * de Vercel y registra reportes CSP localmente sin salir a terceros.
 */
export function createCspRequestHandler({
  distDir,
  mode = 'report-only',
  env = 'qa',
  reportUri = '/__csp-report',
  onReport = null,
}) {
  const reports = [];
  const cspValue = buildCspPolicy(env, { reportUri });
  const cspHeaderName = mode === 'enforce'
    ? 'Content-Security-Policy'
    : 'Content-Security-Policy-Report-Only';

  const securityHeaders = {
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    [cspHeaderName]: cspValue,
  };

  const handler = (req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');

    if (req.method === 'POST' && reqUrl.pathname === reportUri) {
      let body = '';
      req.on('data', (chunk) => {
        if (body.length < 16384) body += chunk.toString('utf8');
      });
      req.on('end', () => {
        const sanitized = sanitizeCspReport(body);
        reports.push(sanitized);
        if (typeof onReport === 'function') onReport(sanitized);
        res.writeHead(204, { 'Cache-Control': 'no-store' });
        res.end();
      });
      return;
    }

    if (reqUrl.pathname === '/__csp-reports' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ mode, env, count: reports.length, reports }));
      return;
    }

    const safeRel = path.normalize(reqUrl.pathname).replace(/^(\.\.[/\\])+/, '');
    let filePath = path.join(distDir, safeRel === '/' ? 'index.html' : safeRel);
    const hasExtension = Boolean(path.extname(filePath));

    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      if (!hasExtension) {
        filePath = path.join(distDir, 'index.html');
      } else {
        res.writeHead(404, { ...securityHeaders, 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const isHtml = ext === '.html';
    const cacheControl = isHtml
      ? 'public, max-age=0, must-revalidate'
      : (safeRel.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'public, max-age=3600, must-revalidate');

    res.writeHead(200, {
      ...securityHeaders,
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
    });
    fs.createReadStream(filePath).pipe(res);
  };

  return { handler, reports, cspHeaderName, cspValue };
}

export function createCspTestServer(options) {
  const ctx = createCspRequestHandler(options);
  const server = http.createServer(ctx.handler);
  return { server, ...ctx };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const mode = process.env.CSP_MODE === 'enforce' ? 'enforce' : 'report-only';
  const env = process.env.CSP_ENV === 'prod' ? 'prod' : 'qa';
  const port = Number(process.env.PORT || 4179);
  const distDir = path.resolve(process.env.DIST_DIR || '/tmp/jbs-qa-m5-dist');

  const { server, cspHeaderName } = createCspTestServer({
    distDir,
    mode,
    env,
    onReport: (r) => {
      console.warn('[CSP-REPORT-LOCAL]', JSON.stringify(r));
    },
  });

  server.listen(port, '127.0.0.1', () => {
    console.log(`Servidor local CSP (${cspHeaderName}) escuchando en http://127.0.0.1:${port}`);
  });
}
