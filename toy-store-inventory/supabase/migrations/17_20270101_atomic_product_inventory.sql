BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS stock_revision bigint NOT NULL DEFAULT 0;
ALTER TABLE public.products ALTER COLUMN stock SET NOT NULL;
ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_stock_nonnegative;
ALTER TABLE public.products ADD CONSTRAINT products_stock_nonnegative CHECK (stock >= 0);
DO $$
BEGIN
  IF EXISTS (SELECT FROM public.products p LEFT JOIN
    (SELECT product_id, sum(quantity_delta) balance FROM public.inventory_kardex GROUP BY product_id) k
    ON p.id=k.product_id WHERE p.stock IS DISTINCT FROM k.balance)
  THEN RAISE EXCEPTION 'Conciliar Kardex antes de continuar'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.track_stock_revision() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  NEW.stock_revision := CASE WHEN TG_OP='INSERT' THEN 0
    WHEN NEW.stock IS DISTINCT FROM OLD.stock THEN OLD.stock_revision + 1 ELSE OLD.stock_revision END;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS track_stock_revision ON public.products;
CREATE TRIGGER track_stock_revision BEFORE INSERT OR UPDATE ON public.products
FOR EACH ROW EXECUTE FUNCTION public.track_stock_revision();

CREATE OR REPLACE FUNCTION public.save_product_atomic(
  p_product_id uuid, p_expected_stock integer, p_expected_revision bigint,
  p_patch jsonb, p_reason text, p_movement_type text DEFAULT 'AJUSTE_MANUAL'
) RETURNS public.products LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  prev public.products;
  item public.products;
BEGIN
  IF public.has_inventory_permission() IS NOT TRUE THEN
    RAISE EXCEPTION 'Permiso de inventario requerido' USING ERRCODE='42501';
  END IF;
  SELECT * INTO STRICT prev FROM public.products WHERE id=p_product_id FOR UPDATE;
  IF prev.stock IS DISTINCT FROM p_expected_stock OR prev.stock_revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'El inventario cambió. Recarga el producto o exporta de nuevo el archivo.' USING ERRCODE='PT409';
  END IF;
  IF jsonb_typeof(p_patch->'stock') IS DISTINCT FROM 'number' OR (p_patch->>'stock') !~ '^[0-9]+$'
    OR p_patch - ARRAY['sku','name','brand','description','ageRange','categoryId','costPrice','sellingPrice',
      'discountPrice','stock','minStock','section','imageUrl','images'] <> '{}'::jsonb THEN
    RAISE EXCEPTION 'Stock o campos inválidos';
  END IF;
  item := jsonb_populate_record(prev,p_patch);
  UPDATE public.products SET sku=item.sku, name=item.name, brand=item.brand, description=item.description,
    "ageRange"=item."ageRange", "categoryId"=item."categoryId", "costPrice"=item."costPrice",
    "sellingPrice"=item."sellingPrice", "discountPrice"=item."discountPrice", "minStock"=item."minStock",
    section=item.section, "imageUrl"=item."imageUrl", images=item.images
    WHERE id=p_product_id RETURNING * INTO STRICT prev;
  IF item.stock <> prev.stock THEN
    RETURN public.adjust_product_stock_atomic(p_product_id,item.stock,p_reason,p_movement_type,NULL);
  END IF;
  RETURN prev;
END $$;
REVOKE EXECUTE ON FUNCTION public.adjust_product_stock_atomic(uuid,integer,text,text,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.save_product_atomic(uuid,integer,bigint,jsonb,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.save_product_atomic(uuid,integer,bigint,jsonb,text,text) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
