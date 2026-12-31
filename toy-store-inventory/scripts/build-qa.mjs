// Solo para el proyecto Vercel de QA. Nunca ejecutar el generador de sitemap de la tienda.
import { build } from 'vite'
import { readFile, writeFile, rm } from 'node:fs/promises'
import process from 'node:process'
import assert from 'node:assert/strict'

assert.equal(process.env.VERCEL_GIT_COMMIT_REF, 'develop')
assert.equal(process.env.VERCEL_PROJECT_ID, 'prj_5m9Iqn1pPjWM4RZACWSDZr0CKBtN')
const endpoint = 'http://127.0.0.1:57328'
process.env.VITE_SUPABASE_URL = endpoint
process.env.VITE_SUPABASE_ANON_KEY = 'jbs-local-only'
await build({ envFile: false, build: { outDir: 'dist' } })
for (const file of ['sitemap.xml', 'ai-catalog.json', 'llms.txt']) await rm('dist/' + file, { force: true })
await writeFile('dist/robots.txt', 'User-agent: *\nDisallow: /\n')
const original = await readFile('dist/index.html', 'utf8')
const entry = original.match(/<script type="module"[^>]*src="(\/assets\/[^"]+\.js)"><\/script>/)
assert.ok(entry)
const policy = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: http://127.0.0.1:57321 http://127.0.0.1:57328; connect-src 'self' " + endpoint + "; form-action 'self'; object-src 'none'; base-uri 'none'"
const html = original.replace(/.*(?:dns-prefetch|canonical|joababyshophn.com).*\n/g, '')
  .replace('<head>', `<head><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="robots" content="noindex,nofollow">`)
  .replace(entry[0], '<script type="module" src="/qa-start.js"></script>')
  .replace('<body>', '<body><aside style="text-align:center;background:#ffedb5;color:#352800;padding:6px;font:14px system-ui">JBS · PRUEBAS LOCALES · Solo datos ficticios</aside><section id="qa-start" style="margin:10vw;font:18px system-ui"><h1>JBS · Pruebas</h1><p>Abre esta página en el Mac de pruebas y permite el acceso a la red local.</p><button id="connect" style="padding:12px">Conectar a Supabase local</button></section>')
await writeFile('dist/index.html', html)
await writeFile('dist/qa-start.js', `
const panel = document.querySelector('#qa-start')
const button = document.querySelector('#connect')
async function connect() {
  button.disabled = true
  try {
    if (location.origin !== 'https://jbs-qa.vercel.app') throw Error()
    const r = await fetch('${endpoint}/health', {signal: AbortSignal.timeout(5000), redirect:'error'})
    if (!r.ok || await r.text() !== 'jbs-qa-1231') throw Error()
    await import('${entry[1]}')
    sessionStorage.setItem('jbs-local-connected','1')
    panel.remove()
  } catch {
    panel.querySelector('p').textContent = 'No se pudo iniciar la tienda. Comprueba el servicio local y el permiso de red del navegador en el Mac de pruebas.'
    button.disabled = false
  }
}
button.onclick = connect
if (sessionStorage.getItem('jbs-local-connected')) connect()
window.open = () => null
document.addEventListener('click', e => {
  const link = e.target.closest('a[href]')
  if (link && link.origin !== location.origin) e.preventDefault()
}, true)
`)
