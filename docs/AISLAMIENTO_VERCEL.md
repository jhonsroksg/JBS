# Aislamiento de Despliegues en Vercel (`jbs` Producción vs `jbs-qa`)

## 1. Riesgo identificado

En el proyecto de producción (`jbs`), `vercel.json` de la raíz únicamente tenía:
```json
"git": { "deploymentEnabled": { "develop": false } }
```
Esto dejaba habilitada la creación automática de *Preview Deployments* para ramas como `misiones/*`, `integration/*` y `fix/*` dentro del proyecto `jbs`, donde las variables de entorno de Preview/Production podrían apuntar a la base Supabase y secretos de producción.

---

## 2. Propuesta de Aislamiento

### A. Configuración en `vercel.json` (raíz, proyecto `jbs`)
Se restringe `git.deploymentEnabled` deshabilitando explícitamente `develop`, `misiones/*`, `integration/*` y `fix/*`:
```json
"git": {
  "deploymentEnabled": {
    "develop": false,
    "misiones/*": false,
    "integration/*": false,
    "fix/*": false
  }
}
```

### B. Regla recomendada en el Panel de Vercel (`jbs` -> Settings -> Git -> Ignored Build Step)
Para impedir de raíz que cualquier rama distinta de `main` dispare compilaciones conectadas a producción en `jbs`:
```bash
if [ "$VERCEL_GIT_COMMIT_REF" = "main" ]; then exit 1; else exit 0; fi
```
*(En Vercel, `exit 0` omite el build y `exit 1` lo ejecuta; de este modo solo `main` compila en `jbs`).*

### C. Proyecto independiente `jbs-qa` (`toy-store-inventory/vercel.json`)
- El proyecto `jbs-qa` utiliza `toy-store-inventory` como *Root Directory* y lee exclusivamente `toy-store-inventory/vercel.json`.
- Sus variables de entorno deben apuntar únicamente al entorno QA (`jbs-qa-1231` o proyecto Supabase QA dedicado), nunca a `yzzxqwqmxpmqododtsie.supabase.co` ni a credenciales de Resend de producción.
- Ninguna rama `misiones/*`, `integration/*` o `fix/*` debe conectarse a recursos de producción.
