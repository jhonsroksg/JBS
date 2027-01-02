// Evita iniciar una carga si React desmontó el componente o cambió el filtro
// antes de la siguiente microtarea, incluido el montaje doble de StrictMode.
export function scheduleLoad(load) {
  let cancelled = false
  queueMicrotask(() => {
    if (!cancelled) load()
  })
  return () => { cancelled = true }
}
