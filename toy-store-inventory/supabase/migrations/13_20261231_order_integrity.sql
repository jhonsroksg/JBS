-- Después de 11 y 12, con las ediciones administrativas pausadas.
BEGIN;
SET LOCAL lock_timeout = '5s';

REVOKE UPDATE, DELETE, TRUNCATE ON public.orders FROM PUBLIC, anon, authenticated;
DO $$
BEGIN
  IF has_any_column_privilege('authenticated','public.orders','UPDATE')
     OR has_any_column_privilege('anon','public.orders','UPDATE')
     OR has_table_privilege('authenticated','public.orders','DELETE')
     OR has_table_privilege('anon','public.orders','DELETE') THEN
    RAISE EXCEPTION 'Revisar privilegios heredados y por columna en orders';
  END IF;
END $$;

-- El catálogo alimenta la lista de estados válidos. Settings exige administrador.
ALTER TABLE public.order_statuses ENABLE ROW LEVEL SECURITY;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.order_statuses FROM PUBLIC, anon;
REVOKE TRUNCATE ON public.order_statuses FROM authenticated;
DROP POLICY IF EXISTS jbs_status_insert ON public.order_statuses;
DROP POLICY IF EXISTS jbs_status_update ON public.order_statuses;
DROP POLICY IF EXISTS jbs_status_delete ON public.order_statuses;
CREATE POLICY jbs_status_insert ON public.order_statuses AS RESTRICTIVE FOR INSERT
  WITH CHECK ((SELECT auth.jwt()->>'aal')='aal2' AND (SELECT public.is_admin(auth.uid())));
CREATE POLICY jbs_status_update ON public.order_statuses AS RESTRICTIVE FOR UPDATE
  USING ((SELECT auth.jwt()->>'aal')='aal2' AND (SELECT public.is_admin(auth.uid())));
CREATE POLICY jbs_status_delete ON public.order_statuses AS RESTRICTIVE FOR DELETE
  USING ((SELECT auth.jwt()->>'aal')='aal2' AND (SELECT public.is_admin(auth.uid())));

-- El trigger se ejecuta dentro de la transacción de inventario. Un rechazo
-- revierte también las reservas y existencias que ya haya ajustado la RPC.
CREATE OR REPLACE FUNCTION public.jbs_validate_order_state()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP='INSERT' AND NEW.status IS DISTINCT FROM 'Pendiente' THEN
    RAISE EXCEPTION 'Un pedido nuevo debe estar pendiente';
  END IF;
  IF NEW.status IS NULL OR btrim(NEW.status)='' OR NEW.status<>btrim(NEW.status) THEN
    RAISE EXCEPTION 'Estado de pedido inválido';
  END IF;
  IF NEW.status NOT IN ('Pendiente','Enviado','Completado','Cancelado') THEN
    IF lower(NEW.status) IN ('pendiente','enviado','completado','cancelado') THEN
      RAISE EXCEPTION 'Usa el nombre exacto del estado del sistema';
    END IF;
    PERFORM 1 FROM public.order_statuses WHERE name=NEW.status FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Estado de pedido no registrado'; END IF;
  END IF;
  IF TG_OP='UPDATE' AND OLD.status='Cancelado' AND NEW.status NOT IN ('Cancelado','Pendiente') THEN
    RAISE EXCEPTION 'Reactiva el pedido en Pendiente antes de cambiar su estado';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS jbs_order_state ON public.orders;
CREATE TRIGGER jbs_order_state BEFORE INSERT OR UPDATE OF status ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.jbs_validate_order_state();

CREATE OR REPLACE FUNCTION public.trash_order_atomic(p_id uuid, p_revision integer, p_action text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  current_order public.orders;
BEGIN
  IF NOT EXISTS (
    SELECT FROM public.user_roles r WHERE r.user_id = auth.uid() AND (
      (r.role = 'admin' AND auth.jwt()->>'aal' = 'aal2') OR
      (r.role IN ('empleado','vendedor','personalizado','inventario')
       AND coalesce(r.permissions @> '{"pedidos":true}'::jsonb, r.role IN ('empleado','vendedor')))
    )
  ) THEN RAISE EXCEPTION 'Se requiere permiso de pedidos' USING ERRCODE='42501'; END IF;

  SELECT * INTO current_order FROM public.orders WHERE id=p_id FOR UPDATE;
  IF NOT FOUND OR current_order.inventory_revision IS DISTINCT FROM p_revision THEN
    RAISE EXCEPTION 'El pedido cambió o ya no existe. Actualiza la lista.';
  END IF;
  IF current_order.status IS DISTINCT FROM 'Cancelado' THEN
    RAISE EXCEPTION 'Solo se pueden eliminar pedidos cancelados';
  END IF;
  IF p_action='archive' AND current_order."isDeleted" IS NOT TRUE THEN
    UPDATE public.orders SET "isDeleted"=true, inventory_revision=inventory_revision+1 WHERE id=p_id;
  ELSIF p_action='purge' AND current_order."isDeleted" IS TRUE THEN
    DELETE FROM public.orders WHERE id=p_id;
  ELSE
    RAISE EXCEPTION 'Operación de papelera no válida para este pedido';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.trash_order_atomic(uuid,integer,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.trash_order_atomic(uuid,integer,text) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
