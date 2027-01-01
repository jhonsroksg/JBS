/**
 * Utilidades para construir, validar y redactar reportes de
 * Content-Security-Policy (CSP) en JOA BABY SHOP.
 */

export const PROD_SUPABASE_ORIGIN = 'https://yzzxqwqmxpmqododtsie.supabase.co';
export const PROD_SUPABASE_WSS = 'wss://yzzxqwqmxpmqododtsie.supabase.co';

const SENSITIVE_QUERY_PARAM = /([?&](?:token|access_token|refresh_token|code|apikey|key|secret|password|email|phone)=)[^&#\s]*/gi;
const JWT_PATTERN = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;

/**
 * Construye el valor de CSP por entorno.
 * @param {'prod'|'qa'} env
 * @param {{ reportUri?: string }} [options]
 * @returns {string}
 */
export function buildCspPolicy(env = 'prod', options = {}) {
  const isQa = env === 'qa';
  const connectSources = isQa
    ? ["'self'", 'http://127.0.0.1:57321', 'http://127.0.0.1:57328', 'ws://127.0.0.1:57321', 'ws://127.0.0.1:57328']
    : ["'self'", PROD_SUPABASE_ORIGIN, PROD_SUPABASE_WSS];

  const imgSources = isQa
    ? [
        "'self'",
        'data:',
        'blob:',
        'http://127.0.0.1:57321',
        'http://127.0.0.1:57328',
        'https://api.qrserver.com',
        'https://chart.googleapis.com',
        'https://via.placeholder.com',
      ]
    : [
        "'self'",
        'data:',
        'blob:',
        PROD_SUPABASE_ORIGIN,
        'https://joababyshophn.com',
        'https://api.qrserver.com',
        'https://chart.googleapis.com',
        'https://via.placeholder.com',
      ];

  const directives = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    `img-src ${imgSources.join(' ')}`,
    `connect-src ${connectSources.join(' ')}`,
    "frame-src 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self' https://wa.me https://api.whatsapp.com",
  ];

  if (options.reportUri) {
    directives.push(`report-uri ${options.reportUri}`);
  }

  return `${directives.join('; ')};`;
}

/**
 * Redacta URLs y cadenas con posibles tokens, códigos OAuth o PII
 * antes de almacenar o imprimir un reporte de violación CSP.
 * @param {string} value
 * @returns {string}
 */
export function redactSensitiveText(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(SENSITIVE_QUERY_PARAM, '$1[REDACTED]')
    .replace(JWT_PATTERN, '[REDACTED_JWT]');
}

/**
 * Normaliza y redacta un reporte CSP recibido en local.
 * @param {unknown} rawBody
 * @returns {object}
 */
export function sanitizeCspReport(rawBody) {
  let parsed = rawBody;
  if (typeof rawBody === 'string') {
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return {
        receivedAt: new Date().toISOString(),
        malformed: true,
        snippet: redactSensitiveText(rawBody.slice(0, 200)),
      };
    }
  }

  const report = parsed && typeof parsed === 'object'
    ? (parsed['csp-report'] || parsed.body || parsed)
    : {};

  return {
    receivedAt: new Date().toISOString(),
    documentUri: redactSensitiveText(String(report['document-uri'] || report.documentURL || '')),
    blockedUri: redactSensitiveText(String(report['blocked-uri'] || report.blockedURL || '')),
    violatedDirective: String(report['violated-directive'] || report.effectiveDirective || ''),
    disposition: String(report.disposition || ''),
    sourceFile: redactSensitiveText(String(report['source-file'] || report.sourceFile || '')),
    lineNumber: Number.isFinite(report['line-number']) ? report['line-number'] : (report.lineNumber ?? null),
  };
}
