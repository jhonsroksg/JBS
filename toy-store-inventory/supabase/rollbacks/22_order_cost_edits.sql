-- Conservar los costos corregidos. Suspender ediciones hasta la reaplicación.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP TRIGGER jbs_order_costs_after_edit ON public.orders;
DROP FUNCTION public.jbs_order_costs_changed();
DROP FUNCTION public.jbs_sync_order_costs(uuid,jsonb,jsonb);
COMMIT;
