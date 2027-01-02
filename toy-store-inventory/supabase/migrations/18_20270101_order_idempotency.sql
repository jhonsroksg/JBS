-- ============================================================================
-- MIGRACIÓN 18: IDEMPOTENCIA EN CREACIÓN ATÓMICA DE PEDIDOS (MISIÓN 20)
-- FECHA: 2027-01-01
-- OBJETIVO:
-- 1. Añadir columna idempotency_key con índice único parcial en public.orders.
-- 2. Actualizar public.create_order_atomic(jsonb) para serializar reintentos
--    concurrentes con pg_advisory_xact_lock y devolver el pedido existente sin
--    duplicar órdenes ni descontar inventario dos veces.
-- ============================================================================

BEGIN;

ALTER TABLE public.orders
ADD COLUMN IF NOT EXISTS idempotency_key TEXT DEFAULT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_idempotency_key_unique
ON public.orders (idempotency_key)
WHERE idempotency_key IS NOT NULL;

CREATE OR REPLACE FUNCTION public.create_order_atomic(order_data jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_order_id UUID := gen_random_uuid();
    v_idempotency_key TEXT;
    v_existing_order RECORD;
    new_order RECORD;
    v_items JSONB;
    is_layaway BOOLEAN := FALSE;
    v_layaway_id UUID := NULL;
    v_layaway_rec RECORD;
    v_delivery_type TEXT;

    v_norm_name TEXT;
    v_norm_email TEXT;
    v_norm_phone TEXT;
    v_norm_address TEXT;
    v_norm_dept TEXT;
    v_norm_muni TEXT;
    v_existing_customer_id UUID;
    v_customer_id UUID;

    v_payment_method_input TEXT;
    v_canonical_payment_method TEXT;

    r_item RECORD;
    v_prod_rec RECORD;
    v_layaway_item RECORD;
    v_unit_price NUMERIC(12,2);
    v_item_total NUMERIC(12,2);
    v_remaining_reserved INT;
    v_extra_to_deduct INT;
    v_official_items JSONB := '[]'::JSONB;

    v_subtotal NUMERIC(12,2) := 0.00;
    v_discount NUMERIC(12,2) := 0.00;
    v_delivery_cost NUMERIC(12,2) := 0.00;
    v_delivery_name TEXT;
    v_delivery_id UUID := NULL;
    v_total NUMERIC(12,2) := 0.00;

    v_coupon_param JSONB;
    v_coupon_code TEXT := NULL;
    v_coupon_id UUID := NULL;
    v_coupon_rec RECORD;
    v_official_coupon JSONB := NULL;
    v_delivery_method_param TEXT;
    v_del_rec RECORD;
    v_actor_scope TEXT := CASE WHEN auth.uid() IS NULL THEN 'public' ELSE 'admin' END;
BEGIN
    PERFORM set_config('jbs.in_atomic_order', 'true', true);

    v_idempotency_key := NULLIF(LEFT(TRIM(COALESCE(order_data->>'idempotencyKey', order_data->>'idempotency_key', '')), 128), '');
    IF v_idempotency_key IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtextextended(v_idempotency_key, 0));
        SELECT * INTO v_existing_order
        FROM public.orders
        WHERE idempotency_key = v_idempotency_key
        LIMIT 1;

        IF FOUND THEN
            RETURN to_jsonb(v_existing_order);
        END IF;
    END IF;

    v_norm_name := TRIM(COALESCE(order_data->>'customerName', ''));
    IF v_norm_name = '' OR LENGTH(v_norm_name) < 2 OR LENGTH(v_norm_name) > 150 THEN
        RAISE EXCEPTION 'El nombre del cliente debe tener entre 2 y 150 caracteres.';
    END IF;

    v_norm_email := LOWER(TRIM(COALESCE(order_data->>'customerEmail', '')));
    IF v_norm_email = '' OR v_norm_email !~* '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$' THEN
        RAISE EXCEPTION 'El formato del correo electrónico "%" no es válido.', v_norm_email;
    END IF;

    v_norm_phone := REGEXP_REPLACE(TRIM(COALESCE(order_data->>'customerPhone', '')), '[^0-9\+\-\s\(\)]', '', 'g');
    IF v_norm_phone = '' OR LENGTH(v_norm_phone) < 7 OR LENGTH(v_norm_phone) > 25 THEN
        RAISE EXCEPTION 'El número de teléfono debe tener entre 7 y 25 caracteres.';
    END IF;

    v_norm_address := TRIM(COALESCE(order_data->>'customerAddress', ''));
    v_norm_dept := TRIM(COALESCE(order_data->>'department', 'Francisco Morazán'));
    v_norm_muni := TRIM(COALESCE(order_data->>'municipality', 'Distrito Central'));

    v_items := order_data->'items';
    IF v_items IS NULL OR jsonb_typeof(v_items) != 'array' OR jsonb_array_length(v_items) = 0 THEN
        RAISE EXCEPTION 'El pedido debe contener al menos un producto válido en el carrito.';
    END IF;

    v_payment_method_input := TRIM(COALESCE(order_data->>'paymentMethod', ''));
    SELECT name INTO v_canonical_payment_method FROM public.payment_methods WHERE LOWER(TRIM(name)) = LOWER(v_payment_method_input) LIMIT 1;
    IF NOT FOUND THEN RAISE EXCEPTION 'El método de pago "%" no es válido o no está disponible.', v_payment_method_input; END IF;

    is_layaway := COALESCE((order_data->>'is_layaway_order')::BOOLEAN, false);
    IF (order_data->>'layaway_id' IS NOT NULL AND TRIM(order_data->>'layaway_id') != '') OR
       (order_data->>'layaway_code' IS NOT NULL AND TRIM(order_data->>'layaway_code') != '') THEN
        is_layaway := TRUE;

        IF order_data->>'layaway_code' IS NOT NULL AND TRIM(order_data->>'layaway_code') != '' THEN
            SELECT * INTO v_layaway_rec FROM public.layaways WHERE UPPER(code) = UPPER(TRIM(order_data->>'layaway_code')) LIMIT 1;
        ELSE
            BEGIN
                v_layaway_id := (order_data->>'layaway_id')::UUID;
                SELECT * INTO v_layaway_rec FROM public.layaways WHERE id = v_layaway_id LIMIT 1;
            EXCEPTION WHEN OTHERS THEN
                SELECT * INTO v_layaway_rec FROM public.layaways WHERE UPPER(code) = UPPER(TRIM(order_data->>'layaway_id')) LIMIT 1;
            END;
        END IF;

        IF NOT FOUND OR v_layaway_rec.id IS NULL THEN RAISE EXCEPTION 'El apartado especificado no existe o no es válido.'; END IF;
        IF v_layaway_rec.status != 'active' THEN RAISE EXCEPTION 'El apartado no se encuentra activo.'; END IF;
        IF v_layaway_rec.expires_at IS NOT NULL AND v_layaway_rec.expires_at < now() THEN RAISE EXCEPTION 'El apartado ha expirado.'; END IF;
        v_layaway_id := v_layaway_rec.id;
    END IF;

    v_delivery_type := LOWER(TRIM(COALESCE(order_data->>'delivery_type', 'standard')));

    FOR r_item IN
        SELECT
            COALESCE(x.product_id, x.id, x."productId")::UUID AS product_id,
            SUM(x.quantity)::INT AS total_qty,
            BOOL_OR(COALESCE(x.wrap_gift, false)) AS wrap_gift
        FROM jsonb_to_recordset(v_items) AS x(id TEXT, product_id TEXT, "productId" TEXT, quantity NUMERIC, wrap_gift BOOLEAN)
        GROUP BY COALESCE(x.product_id, x.id, x."productId")::UUID
        ORDER BY product_id
    LOOP
        SELECT id, name, sku, "sellingPrice", "discountPrice", stock, "imageUrl"
        INTO v_prod_rec FROM public.products WHERE id = r_item.product_id FOR UPDATE;

        IF NOT FOUND THEN RAISE EXCEPTION 'El producto con ID % ya no existe.', r_item.product_id; END IF;

        IF v_prod_rec."discountPrice" IS NOT NULL AND v_prod_rec."discountPrice" > 0 AND v_prod_rec."discountPrice" < v_prod_rec."sellingPrice" THEN
            v_unit_price := ROUND(v_prod_rec."discountPrice"::NUMERIC, 2);
        ELSE
            v_unit_price := ROUND(v_prod_rec."sellingPrice"::NUMERIC, 2);
        END IF;

        v_item_total := ROUND((v_unit_price * r_item.total_qty), 2);
        v_subtotal := v_subtotal + v_item_total;

        IF is_layaway = TRUE AND v_layaway_id IS NOT NULL THEN
            SELECT * INTO v_layaway_item FROM public.layaway_items WHERE layaway_id = v_layaway_id AND product_id = r_item.product_id FOR UPDATE;
            IF NOT FOUND THEN RAISE EXCEPTION 'El producto "%" no pertenece al apartado especificado.', v_prod_rec.name; END IF;

            v_remaining_reserved := v_layaway_item.quantity_reserved - v_layaway_item.quantity_bought;
            v_extra_to_deduct := CASE WHEN v_remaining_reserved > 0 THEN (CASE WHEN r_item.total_qty > v_remaining_reserved THEN r_item.total_qty - v_remaining_reserved ELSE 0 END) ELSE r_item.total_qty END;

            IF v_extra_to_deduct > 0 THEN
                IF v_prod_rec.stock < v_extra_to_deduct THEN
                    RAISE EXCEPTION 'STOCK_INSUFICIENTE:%|disponible:%|solicitado:%', v_prod_rec.name, v_prod_rec.stock, v_extra_to_deduct;
                END IF;
                PERFORM set_config('jbs.kardex_type', 'VENTA', true);
                PERFORM set_config('jbs.kardex_reason', 'Venta excedente sobre reserva de apartado', true);
                PERFORM set_config('jbs.kardex_ref_type', 'order', true);
                PERFORM set_config('jbs.kardex_ref_id', v_order_id::text, true);
                PERFORM set_config('jbs.kardex_actor_scope', v_actor_scope, true);
                UPDATE public.products SET stock = stock - v_extra_to_deduct WHERE id = r_item.product_id;
            END IF;

            UPDATE public.layaway_items SET quantity_bought = quantity_bought + r_item.total_qty WHERE id = v_layaway_item.id;
        ELSE
            IF v_prod_rec.stock < r_item.total_qty THEN
                RAISE EXCEPTION 'STOCK_INSUFICIENTE:%|disponible:%|solicitado:%', v_prod_rec.name, v_prod_rec.stock, r_item.total_qty;
            END IF;
            PERFORM set_config('jbs.kardex_type', 'VENTA', true);
            PERFORM set_config('jbs.kardex_reason', 'Venta en pedido', true);
            PERFORM set_config('jbs.kardex_ref_type', 'order', true);
            PERFORM set_config('jbs.kardex_ref_id', v_order_id::text, true);
            PERFORM set_config('jbs.kardex_actor_scope', v_actor_scope, true);
            UPDATE public.products SET stock = stock - r_item.total_qty WHERE id = r_item.product_id;
        END IF;

        v_official_items := v_official_items || jsonb_build_object(
            'id', v_prod_rec.id,
            'product_id', v_prod_rec.id,
            'productId', v_prod_rec.id,
            'name', v_prod_rec.name,
            'sku', COALESCE(v_prod_rec.sku, ''),
            'price', v_unit_price,
            'quantity', r_item.total_qty,
            'total', v_item_total,
            'image_url', COALESCE(v_prod_rec."imageUrl", ''),
            'wrap_gift', r_item.wrap_gift,
            'product', jsonb_build_object(
                'id', v_prod_rec.id,
                'name', v_prod_rec.name,
                'sellingPrice', v_prod_rec."sellingPrice",
                'discountPrice', v_prod_rec."discountPrice"
            )
        );
    END LOOP;

    v_coupon_param := order_data->'coupon';
    IF v_coupon_param IS NOT NULL AND jsonb_typeof(v_coupon_param) = 'object' THEN
        v_coupon_code := UPPER(TRIM(COALESCE(v_coupon_param->>'code', '')));
        IF v_coupon_param->>'id' IS NOT NULL THEN
            BEGIN v_coupon_id := (v_coupon_param->>'id')::UUID; EXCEPTION WHEN OTHERS THEN v_coupon_id := NULL; END;
        END IF;
    ELSIF order_data->>'couponCode' IS NOT NULL THEN
        v_coupon_code := UPPER(TRIM(COALESCE(order_data->>'couponCode', '')));
    END IF;

    IF v_coupon_code IS NOT NULL AND v_coupon_code != '' THEN
        SELECT id, code, "discountType", "discountValue", "isActive" INTO v_coupon_rec FROM public.coupons
        WHERE (UPPER(code) = v_coupon_code OR (v_coupon_id IS NOT NULL AND id = v_coupon_id)) AND "isActive" = true LIMIT 1;

        IF FOUND THEN
            v_discount := CASE WHEN v_coupon_rec."discountType" = 'percentage' THEN ROUND((v_subtotal * (v_coupon_rec."discountValue"::NUMERIC / 100.0)), 2) ELSE ROUND(v_coupon_rec."discountValue"::NUMERIC, 2) END;
            v_discount := LEAST(v_discount, v_subtotal);
            v_official_coupon := jsonb_build_object('id', v_coupon_rec.id, 'code', v_coupon_rec.code, 'discountType', v_coupon_rec."discountType", 'discountValue', v_coupon_rec."discountValue");
        END IF;
    END IF;

    IF v_delivery_type = 'party' THEN
        v_delivery_cost := 0.00;
        v_delivery_name := 'Entregar directamente el día de la fiesta';
    ELSIF v_delivery_type = 'pickup' OR LOWER(TRIM(COALESCE(order_data->>'deliveryMethodName', ''))) LIKE '%reco%' THEN
        v_delivery_cost := 0.00;
        v_delivery_name := 'Recoger en tienda';
    ELSE
        v_delivery_method_param := NULLIF(TRIM(COALESCE(order_data->>'deliveryMethodId', '')), '');
        IF v_delivery_method_param IS NULL THEN RAISE EXCEPTION 'Debe seleccionar un método de envío válido.'; END IF;
        BEGIN v_delivery_id := v_delivery_method_param::UUID; EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'Método de envío no válido.'; END;
        SELECT id, name, cost INTO v_del_rec FROM public.delivery_methods WHERE id = v_delivery_id LIMIT 1;
        IF NOT FOUND THEN RAISE EXCEPTION 'El método de envío seleccionado no existe.'; END IF;
        v_delivery_cost := ROUND(COALESCE(v_del_rec.cost, 0.00)::NUMERIC, 2);
        v_delivery_name := v_del_rec.name;
    END IF;

    v_total := GREATEST(v_subtotal - v_discount, 0.00) + v_delivery_cost;

    SELECT id INTO v_existing_customer_id FROM public.customers WHERE LOWER(email) = v_norm_email FOR UPDATE;
    IF FOUND THEN
        UPDATE public.customers
        SET name = v_norm_name, phone = COALESCE(NULLIF(v_norm_phone, ''), phone), address = COALESCE(NULLIF(v_norm_address, ''), address), "totalOrders" = COALESCE("totalOrders", 0) + 1
        WHERE id = v_existing_customer_id RETURNING id INTO v_customer_id;
    ELSE
        INSERT INTO public.customers (name, email, phone, address, "totalOrders", created_at)
        VALUES (v_norm_name, v_norm_email, v_norm_phone, v_norm_address, 1, NOW()) RETURNING id INTO v_customer_id;
    END IF;

    INSERT INTO public.orders (
        id, customer_id, "customerName", "customerEmail", "customerPhone", "customerAddress", department, municipality,
        "paymentMethod", "deliveryMethodId", "deliveryMethodName", items, subtotal, coupon, "discountAmount",
        "deliveryCost", total, status, date, is_layaway_order, layaway_id, delivery_type, wrap_gift, idempotency_key
    ) VALUES (
        v_order_id, v_customer_id, v_norm_name, v_norm_email, v_norm_phone, v_norm_address, v_norm_dept, v_norm_muni,
        v_canonical_payment_method, v_delivery_id, v_delivery_name, v_official_items, v_subtotal, v_official_coupon,
        v_discount, v_delivery_cost, v_total, 'Pendiente', NOW(), is_layaway, v_layaway_id, v_delivery_type,
        COALESCE((order_data->>'wrap_gift')::BOOLEAN, false), v_idempotency_key
    ) RETURNING * INTO new_order;

    PERFORM set_config('jbs.kardex_type', '', true);
    PERFORM set_config('jbs.kardex_reason', '', true);
    PERFORM set_config('jbs.kardex_ref_type', '', true);
    PERFORM set_config('jbs.kardex_ref_id', '', true);
    PERFORM set_config('jbs.kardex_actor_scope', '', true);

    RETURN to_jsonb(new_order);
END;
$function$;

COMMIT;
