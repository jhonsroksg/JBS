/* global process, Buffer */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Writable } from 'node:stream';
import {
  buildCspPolicy,
  redactSensitiveText,
  sanitizeCspReport,
  PROD_SUPABASE_ORIGIN,
  PROD_SUPABASE_WSS,
} from '../cspPolicy.js';
import { createCspRequestHandler } from '../../../scripts/csp-local-server.mjs';

function parseDirectives(cspString) {
  const map = new Map();
  for (const rawPart of cspString.split(';')) {
    const part = rawPart.trim();
    if (!part) continue;
    const [name, ...values] = part.split(/\s+/);
    map.set(name, values);
  }
  return map;
}

describe('Misión 05: Política CSP, Aislamiento por Entorno y Servidor Local', () => {
  const appRoot = process.cwd();
  const repoRoot = path.resolve(appRoot, '..');

  it('mantiene las restricciones obligatorias incluso con la política completa en modo reporte', () => {
    for (const dir of [appRoot, repoRoot]) {
      const config = JSON.parse(fs.readFileSync(path.join(dir, 'vercel.json'), 'utf8'));
      const headers = config.headers.find(h => h.source === '/(.*)').headers;
      const enforced = parseDirectives(headers.find(h => h.key === 'Content-Security-Policy').value);
      assert.deepEqual(enforced.get('script-src'), ["'self'"]);
      for (const directive of ['object-src', 'base-uri', 'frame-ancestors']) {
        assert.deepEqual(enforced.get(directive), ["'none'"]);
      }
    }
  });

  it('1. Ambos vercel.json (raíz y toy-store-inventory) mantienen CSP Report-Only idéntica, sin comodines ni orígenes de QA/sin uso', () => {
    const rootCfg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'vercel.json'), 'utf8'));
    const appCfg = JSON.parse(fs.readFileSync(path.join(appRoot, 'vercel.json'), 'utf8'));

    const getCsp = (cfg) => {
      const catchAll = cfg.headers.find((h) => h.source === '/(.*)');
      const hdr = catchAll.headers.find((h) => h.key === 'Content-Security-Policy-Report-Only');
      return hdr?.value || '';
    };

    const rootCsp = getCsp(rootCfg);
    const appCsp = getCsp(appCfg);

    assert.ok(rootCsp.length > 0, 'vercel.json raíz debe mantener Content-Security-Policy-Report-Only');
    assert.equal(rootCsp, appCsp, 'Ambos vercel.json deben mantener la política sincronizada');

    const forbiddenTokens = [
      '*.supabase.co',
      '*.vercel.app',
      'fonts.googleapis.com',
      'fonts.gstatic.com',
      'images.unsplash.com',
      'connect.facebook.net',
      'www.facebook.com',
      'localhost',
      '127.0.0.1',
      '57321',
      '57328',
      "'unsafe-eval'",
    ];

    for (const token of forbiddenTokens) {
      assert.ok(!rootCsp.includes(token), `La CSP de producción no debe incluir "${token}"`);
    }

    const directives = parseDirectives(rootCsp);
    assert.deepEqual(directives.get('script-src'), ["'self'"]);
    assert.deepEqual(directives.get('object-src'), ["'none'"]);
    assert.deepEqual(directives.get('base-uri'), ["'none'"]);
    assert.deepEqual(directives.get('frame-ancestors'), ["'none'"]);
    assert.ok(directives.get('connect-src').includes(PROD_SUPABASE_ORIGIN));
    assert.ok(directives.get('connect-src').includes(PROD_SUPABASE_WSS));
    assert.ok(directives.get('form-action').includes('https://wa.me'));
    assert.ok(directives.get('img-src').includes('blob:'));
    assert.ok(directives.get('img-src').includes('data:'));
  });

  it('2. buildCspPolicy separa estrictamente producción de QA sin filtrar localhost/puertos QA a producción', () => {
    const prodCsp = buildCspPolicy('prod');
    const qaCsp = buildCspPolicy('qa', { reportUri: '/__csp-report' });

    assert.ok(!prodCsp.includes('127.0.0.1'));
    assert.ok(!prodCsp.includes('57321'));
    assert.ok(!prodCsp.includes('57328'));
    assert.ok(prodCsp.includes(PROD_SUPABASE_ORIGIN));

    assert.ok(qaCsp.includes('http://127.0.0.1:57321'));
    assert.ok(qaCsp.includes('http://127.0.0.1:57328'));
    assert.ok(qaCsp.includes('report-uri /__csp-report'));
    assert.ok(!qaCsp.includes(PROD_SUPABASE_ORIGIN), 'La política de QA no debe autorizar el Supabase de producción');
  });

  it('3. sanitizeCspReport redacta tokens, JWTs y parámetros sensibles en reportes locales', () => {
    const redacted = redactSensitiveText(
      'https://127.0.0.1:4179/reset?token=secret123&code=oauth999&email=cliente@ejemplo.com'
    );
    assert.ok(!redacted.includes('secret123'));
    assert.ok(!redacted.includes('oauth999'));
    assert.ok(!redacted.includes('cliente@ejemplo.com'));
    assert.ok(redacted.includes('[REDACTED]'));

    const sanitized = sanitizeCspReport({
      'csp-report': {
        'document-uri': 'http://127.0.0.1:4179/login?access_token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig',
        'blocked-uri': 'https://origen-no-permitido.example/script.js?apikey=abc123',
        'violated-directive': 'script-src-elem',
        disposition: 'enforce',
        'source-file': 'http://127.0.0.1:4179/assets/index.js',
        'line-number': 12,
      },
    });

    assert.ok(!sanitized.documentUri.includes('eyJhbGciOiJIUzI1NiJ9'));
    assert.ok(!sanitized.blockedUri.includes('abc123'));
    assert.equal(sanitized.violatedDirective, 'script-src-elem');
    assert.equal(sanitized.disposition, 'enforce');
  });

  it('4. Manejador local reproduce cabeceras en Report-Only y Enforcing sobre rutas directas y recargas, y registra reportes locales', async () => {
    const tempDist = fs.mkdtempSync(path.join('/tmp', 'jbs-csp-test-dist-'));
    fs.writeFileSync(path.join(tempDist, 'index.html'), '<!doctype html><html><body><div id="root"></div></body></html>');
    fs.mkdirSync(path.join(tempDist, 'assets'));
    fs.writeFileSync(path.join(tempDist, 'assets', 'app.js'), 'console.log("ok");');

    const dispatch = (handler, { method = 'GET', url = '/', body = null }) => new Promise((resolve) => {
      const req = new EventEmitter();
      req.method = method;
      req.url = url;

      const chunks = [];
      let statusCode = 200;
      const headers = {};
      const res = new Writable({
        write(chunk, _enc, cb) {
          chunks.push(Buffer.from(chunk));
          cb();
        },
      });
      res.writeHead = (code, hdrs = {}) => {
        statusCode = code;
        for (const [k, v] of Object.entries(hdrs)) {
          headers[k.toLowerCase()] = v;
        }
      };
      const origEnd = res.end.bind(res);
      res.end = (data) => {
        if (data) chunks.push(Buffer.from(data));
        origEnd();
        resolve({ status: statusCode, headers, body: Buffer.concat(chunks).toString('utf8') });
      };

      handler(req, res);
      if (body !== null) {
        req.emit('data', Buffer.from(body, 'utf8'));
        req.emit('end');
      }
    });

    const runScenario = async (mode) => {
      const { handler, reports, cspHeaderName } = createCspRequestHandler({
        distDir: tempDist,
        mode,
        env: 'qa',
      });

      for (const route of ['/', '/producto/juguete-1', '/admin/orders', '/apartado/JBS-001']) {
        const res = await dispatch(handler, { method: 'GET', url: route });
        assert.equal(res.status, 200, `Ruta directa ${route} debe responder 200`);
        assert.ok(res.headers[cspHeaderName.toLowerCase()], `Debe incluir cabecera ${cspHeaderName} en ${route}`);
        assert.equal(res.headers['x-frame-options'], 'DENY');
        assert.equal(res.headers['x-content-type-options'], 'nosniff');
      }

      const postRes = await dispatch(handler, {
        method: 'POST',
        url: '/__csp-report',
        body: JSON.stringify({
          'csp-report': {
            'document-uri': 'http://127.0.0.1:4179/?token=supersecret',
            'blocked-uri': 'http://127.0.0.1:59999/innocuous-disallowed.js',
            'violated-directive': 'script-src',
            disposition: mode,
          },
        }),
      });
      assert.equal(postRes.status, 204);
      assert.equal(reports.length, 1);
      assert.ok(!reports[0].documentUri.includes('supersecret'));
      assert.equal(reports[0].blockedUri, 'http://127.0.0.1:59999/innocuous-disallowed.js');
    };

    try {
      await runScenario('report-only');
      await runScenario('enforce');
    } finally {
      fs.rmSync(tempDist, { recursive: true, force: true });
    }
  });
});
