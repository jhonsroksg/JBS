# Política de Seguridad del Navegador (CSP) · JOA BABY SHOP

## 1. Comparativa de Configuración por Archivo

| Archivo | Entorno | Mecanismo | Estado / Rol |
| :--- | :--- | :--- | :--- |
| `vercel.json` (raíz) | Producción (`jbs` / `joababyshophn.com`) | Cabecera HTTP `Content-Security-Policy-Report-Only` | Política activa en modo de informe; incluye `frame-ancestors 'none'` y orígenes estrictos de producción. |
| `toy-store-inventory/vercel.json` | Preview / QA (`jbs-qa`) | Cabecera HTTP `Content-Security-Policy-Report-Only` | Sincronizada con `vercel.json` raíz para previews en Vercel. |
| `toy-store-inventory/index.html` | Todos | Sin etiqueta `<meta>` CSP | Solo `<link rel="dns-prefetch">` a Supabase y `<link rel="preload">` de fuente local `/fonts/quicksand-latin.woff2`. |
| `toy-store-inventory/scripts/build-qa.mjs` | QA Local (`dist-qa`) | `<meta http-equiv="Content-Security-Policy">` | Aplica CSP obligatoria en local apuntando únicamente a `http://127.0.0.1:57321` y `http://127.0.0.1:57328`. Nota: `<meta>` no soporta `frame-ancestors` ni `report-uri`, los cuales se prueban vía `scripts/csp-local-server.mjs`. |

---

## 2. Política Propuesta por Entorno

### Producción (`jbs` — actualmente en `Content-Security-Policy-Report-Only`)
```text
default-src 'self';
script-src 'self';
style-src 'self' 'unsafe-inline';
font-src 'self' data:;
img-src 'self' data: blob: https://yzzxqwqmxpmqododtsie.supabase.co https://joababyshophn.com https://api.qrserver.com https://chart.googleapis.com https://via.placeholder.com;
connect-src 'self' https://yzzxqwqmxpmqododtsie.supabase.co wss://yzzxqwqmxpmqododtsie.supabase.co;
frame-src 'self';
frame-ancestors 'none';
object-src 'none';
base-uri 'none';
form-action 'self' https://wa.me https://api.whatsapp.com;
```
*(Nota: en producción el WebSocket es `wss://yzzxqwqmxpmqododtsie.supabase.co`).*

### QA Local (`scripts/csp-local-server.mjs` / `src/utils/cspPolicy.js`)
- Sustituye el origen remoto de Supabase por `http://127.0.0.1:57321`, `http://127.0.0.1:57328`, `ws://127.0.0.1:57321`, `ws://127.0.0.1:57328`.
- Añade `report-uri /__csp-report` exclusivamente en el servidor de pruebas local, con redacción automática de tokens, JWTs y parámetros PII.
- No traslada `localhost`, puertos QA ni claves al `vercel.json` comercial.

---

## 3. Matriz de Orígenes, Directivas, Funciones y Decisiones

| Origen / Token | Directiva(s) | Función en JBS | Evidencia en Código | Decisión |
| :--- | :--- | :--- | :--- | :--- |
| `'self'` | `default-src`, `script-src`, `style-src`, `font-src`, `img-src`, `connect-src`, `frame-src`, `form-action` | Bundles JS/CSS de Vite, fuente `/fonts/quicksand-latin.woff2`, assets públicos | `index.html`, `vite build` (`dist/index.html` sin inline scripts) | **Permitido (Esencial)** |
| `'unsafe-inline'` (solo `style-src`) | `style-src` | Estilos dinámicos `style={{...}}` en componentes React | Uso extensivo de `style={{...}}` en `src/pages/` y `src/components/` | **Permitido (Esencial)** |
| `'unsafe-inline'` (en `script-src`) | `script-src` | Ninguna: `vite build` emite `<script type="module" src="/assets/...">` | `dist/index.html` verificado sin `<script>` inline | **Eliminado** |
| `data:` | `font-src`, `img-src` | SVG inline en CSS (`Storefront.css:241`), placeholders SVG (`OptimizedImage.jsx:46`), QR MFA (`MfaSetup.jsx:235`) | `Storefront.css`, `OptimizedImage.jsx`, `MfaSetup.jsx` | **Permitido (Esencial)** |
| `blob:` | `img-src` | Previsualizaciones locales de subida de imágenes y descargas/exports (`URL.createObjectURL`) | `ProductModal.jsx`, exportadores PDF/XLSX | **Permitido (Esencial)** |
| `https://yzzxqwqmxpmqododtsie.supabase.co` | `img-src`, `connect-src` | API REST, Auth, Edge Functions y Storage público de productos | `index.html`, `src/lib/supabaseClient.js` | **Permitido (Esencial, reemplaza `*.supabase.co`)** |
| `wss://yzzxqwqmxpmqododtsie.supabase.co` | `connect-src` | Suscripciones Realtime de Supabase | Cliente `@supabase/supabase-js` | **Permitido (Esencial, reemplaza `wss://*.supabase.co`)** |
| `https://joababyshophn.com` | `img-src` | Imágenes fallback/OG referenciadas por URL absoluta | `LayawayView.jsx:222`, `ProductPage.jsx:23` | **Permitido** |
| `https://api.qrserver.com`, `https://chart.googleapis.com` | `img-src` | Fallback de código QR en configuración MFA si `qr_code` data-URI no llega | `MfaSetup.jsx:235`, `Settings.jsx:1097` | **Permitido (Opcional/Fallback MFA)** |
| `https://via.placeholder.com` | `img-src` | Fallback de imagen cuando un producto no tiene URL | `ProductCard.jsx:35`, `ProductModal.jsx:45`, `ProductPage.jsx:177` | **Permitido (Opcional/Fallback)** |
| `https://wa.me`, `https://api.whatsapp.com` | `form-action` | Enlaces y redirecciones de pedidos/consultas a WhatsApp | `CheckoutModal.jsx`, `LayawayView.jsx`, `Storefront.jsx`, `Orders.jsx` | **Permitido (Esencial)** |
| `'none'` | `frame-ancestors`, `object-src`, `base-uri` | Prevenir clickjacking, plugins Flash/Object e inyección `<base>` | `vercel.json` + `X-Frame-Options: DENY` | **Endurecido** |
| `https://*.supabase.co`, `wss://*.supabase.co`, `https://*.vercel.app` | `img-src`, `connect-src` | Comodines amplios heredados | Reemplazados por origen específico del proyecto | **Eliminado** |
| `https://fonts.googleapis.com`, `https://fonts.gstatic.com` | `style-src`, `font-src` | Sin uso; la fuente se sirve desde `/fonts/quicksand-latin.woff2` | `index.html:35` | **Eliminado** |
| `https://images.unsplash.com` | `img-src` | Sin referencias en `src/` | `git grep` sin coincidencias | **Eliminado** |
| `https://connect.facebook.net`, `https://www.facebook.com` | `script-src`, `img-src`, `connect-src` | Sin script base en `index.html`; `metaPixel.js` es no-op si `window.fbq` no existe | `src/utils/metaPixel.js`, `index.html` | **Eliminado** |
| `https://vercel.live` | `script-src`, `connect-src`, `frame-src` | Barra de preview Vercel (no necesaria en sitio comercial) | Sin referencias en `src/` | **Eliminado de producción** |

---

## 4. Activación y Procedimiento de Reversión (Rollback)

### Requisitos antes de pasar de `Report-Only` a `Content-Security-Policy` en producción
1. Aprobación explícita por separado para modificar el modo en producción.
2. Confirmar cero bloqueos en funciones esenciales (tienda, Storage, login/MFA, admin, carrito, apartados, formularios WhatsApp, PDF, XLSX y descargas `blob:`).

### Procedimiento de Rollback Inmediato
Si al activar `Content-Security-Policy` en producción aparece algún bloqueo inesperado:
1. En `vercel.json` (raíz) y `toy-store-inventory/vercel.json`, renombrar la clave `"Content-Security-Policy"` nuevamente a `"Content-Security-Policy-Report-Only"`.
2. Alternativamente, revertir el commit correspondiente con `git revert <SHA>` y redesplegar en Vercel.
3. Verificar con `curl -I https://joababyshophn.com/` que la cabecera vuelve a `Content-Security-Policy-Report-Only` y la función afectada opera con normalidad.
