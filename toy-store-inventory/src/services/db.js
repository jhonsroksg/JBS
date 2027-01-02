import { supabase } from '../lib/supabaseClient';
import { dataCache, CACHE_TTL } from './dataCache';
import { 
  isStorageBucketAllowed, 
  sanitizeStoragePath, 
  validateStorageFile 
} from '../utils/storageValidation';
import { 
  buildPriceQueryFilter, 
  computeCatalogMaxPrice 
} from '../utils/priceFilter';
import { 
  buildSearchOrClause, 
  findMatchingCategoryIds 
} from '../utils/searchUtils';

export { supabase, dataCache, CACHE_TTL };

/**
 * Columnas públicas estrictamente necesarias para el catálogo, modal, filtros y carrito.
 * Excluye campos sensibles o administrativos como costPrice y minStock.
 */
export const PUBLIC_PRODUCT_FIELDS = 'id, sku, name, brand, description, categoryId, categorySlug, sellingPrice, discountPrice, stock, imageUrl, images, ageRange, section, isNewBadge, showStockBadge, isLimitedBadge, isFeatured, isNew, tags, created_at';

/**
 * Columnas públicas de configuración de tienda necesarias para layout, navbar y footer.
 */
export const PUBLIC_STORE_INFO_FIELDS = 'id, name, phone, welcomeMessage, footer_description, facebook_url, instagram_url, store_address, store_email, hero_image_url, delivery_info, pickup_locations, email_logo_url';

/**
 * REPOSITORY PATTERN - CENTRALIZED DATA ACCESS
 * This service centralizes all Supabase interactions to improve maintainability
 * and follow the single responsibility principle.
 */

// --- 1. PRODUCT REPOSITORY ---
export const productRepository = {
  async getAll() {
    const { data, error } = await supabase
      .from('products')
      .select('*')
      .order('created_at', { ascending: false });
    if (error) throw error;
    return data || [];
  },

  async getPaginated({ page = 0, limit = 24, category = 'all', search = '', minPrice = 0, maxPrice = 100000, ageRange = 'all', section = 'all', categories = null }, { forceRefresh = false } = {}) {
    const cacheKey = `products:paginated:${category}:${section}:${ageRange}:${minPrice}:${maxPrice}:${search}:${page}:${limit}`;

    return dataCache.fetchWithCache(cacheKey, async () => {
      let query = supabase
        .from('products_public')
        .select('*', { count: 'exact' })
        .gt('stock', 0);

      if (category !== 'all') query = query.eq('categoryId', category);
      if (ageRange !== 'all') query = query.eq('ageRange', ageRange);
      // Filtrado por sección con regla especial para 'all':
      // - 'all' (home): mostrar solo BEBÉ y TODOS, excluir MAMÁ y PAPÁ
      // - cualquier sección específica: filtrado estricto (igual a esa sección)
      if (section === 'all') {
        query = query.in('section', ['BEBÉ', 'TODOS']);
      } else {
        query = query.eq('section', section);
      }
      if (search && search.trim()) {
        const availableCategories = (categories && categories.length > 0)
          ? categories
          : (dataCache.get('collection:categories') || []);
        const matchingCategoryIds = findMatchingCategoryIds(search, availableCategories);
        const searchClause = buildSearchOrClause(search, matchingCategoryIds);
        if (searchClause) {
          query = query.or(searchClause);
        }
      }
      
      // Filtro de precio consistente con precio efectivo (discountPrice || sellingPrice)
      if (minPrice > 0) {
        query = query.gte('sellingPrice', minPrice);
      }
      const priceFilterClause = buildPriceQueryFilter(maxPrice);
      if (priceFilterClause) {
        query = query.or(priceFilterClause);
      }

      const from = page * limit;
      const to = from + limit - 1;

      const { data, error, count } = await query
        .order('created_at', { ascending: false })
        .range(from, to);

      if (error) throw error;
      return { 
        products: data || [], 
        total: count || 0,
        hasNextPage: (count || 0) > to + 1
      };
    }, { ttl: CACHE_TTL.CATALOG, forceRefresh });
  },

  async getMaxPrice({ category = 'all', section = 'all' } = {}, { forceRefresh = false } = {}) {
    const cacheKey = `products:maxPrice:${category}:${section}`;

    return dataCache.fetchWithCache(cacheKey, async () => {
      let query = supabase
        .from('products_public')
        .select('sellingPrice, discountPrice')
        .gt('stock', 0);

      if (category !== 'all') {
        query = query.eq('categoryId', category);
      }

      if (section === 'all') {
        query = query.in('section', ['BEBÉ', 'TODOS']);
      } else {
        query = query.eq('section', section);
      }

      // Consulta de solo lectura optimizada: orden descendente por sellingPrice limitando a 10 filas
      // para determinar el precio efectivo superior sin descargar todo el inventario.
      const { data, error } = await query
        .order('sellingPrice', { ascending: false })
        .limit(10);

      if (error) throw error;
      return computeCatalogMaxPrice(data || [], 1000);
    }, { ttl: CACHE_TTL.CATALOG, forceRefresh });
  },

  async getActive() {
    const { data, error } = await supabase
      .from('products_public')
      .select('*')
      .gt('stock', 0)
      .order('name');
    if (error) throw error;
    return data || [];
  },

  async getById(id, { forceRefresh = false } = {}) {
    return dataCache.fetchWithCache(`product:${id}`, async () => {
      const { data, error } = await supabase
        .from('products_public')
        .select('*')
        .eq('id', id)
        .single();
      if (error) throw error;
      return data;
    }, { ttl: CACHE_TTL.CATALOG, forceRefresh });
  },

  async getByIds(ids) {
    if (!Array.isArray(ids) || ids.length === 0) return [];
    // LIVE QUERY (Bypass cache) para garantizar stock exacto en checkout y reconciliación
    const { data, error } = await supabase
      .from('products_public')
      .select('*')
      .in('id', ids);
    if (error) throw error;
    return data || [];
  },

  async update(id, updates) {
    if (updates.updated_at !== undefined) {
      delete updates.updated_at;
    }
    const { data, error } = await supabase
      .from('products')
      .update(updates)
      .eq('id', id)
      .select()
      .single();
    if (error) throw error;
    dataCache.invalidate('products');
    dataCache.invalidate(`product:${id}`);
    return data;
  },

  async create(product) {
    const { data, error } = await supabase
      .from('products')
      .insert([product])
      .select()
      .single();
    if (error) throw error;
    dataCache.invalidate('products');
    return data;
  },

  async delete(id) {
    const { error } = await supabase
      .from('products')
      .delete()
      .eq('id', id);
    if (error) throw error;
    dataCache.invalidate('products');
    dataCache.invalidate(`product:${id}`);
    return true;
  },

  async getForInventory(id) {
    const { data, error } = await supabase.from('products').select('*').eq('id', id).single();
    if (error) throw error;
    return data;
  },

  async saveAtomic(productId, stock, revision, patch, reason, type = 'AJUSTE_MANUAL') {
    const { data, error } = await supabase.rpc('save_product_atomic', {
      p_product_id: productId,
      p_expected_stock: stock,
      p_expected_revision: revision,
      p_patch: patch,
      p_reason: reason,
      p_movement_type: type
    });
    if (error) throw error;
    dataCache.invalidate('products');
    dataCache.invalidate(`product:${productId}`);
    return data;
  }
};

// --- 1B. INVENTORY KARDEX REPOSITORY ---
export const kardexRepository = {
  async getPage({ sku = '', type = 'ALL', reference = '', dateFrom = null, dateTo = null, page = 0, limit = 25 } = {}) {
    const { data, error } = await supabase.rpc('get_inventory_kardex_page', {
      p_sku: sku || null,
      p_type: type || 'ALL',
      p_reference: reference || null,
      p_date_from: dateFrom || null,
      p_date_to: dateTo || null,
      p_page: page,
      p_limit: limit
    });
    if (error) throw error;
    return data || { rows: [], total: 0, summary: { openingBalance: 0, totalIn: 0, totalOut: 0, closingBalance: 0 } };
  },

  async getReconciliation(sku = '') {
    const { data, error } = await supabase.rpc('get_inventory_kardex_reconciliation', {
      p_sku: sku || null
    });
    if (error) throw error;
    return data || [];
  },

  async createCutoff(productId = null) {
    const { data, error } = await supabase.rpc('create_kardex_cutoff', {
      p_product_id: productId || null
    });
    if (error) throw error;
    return data || [];
  }
};

// --- 2. CUSTOMER REPOSITORY ---
export const customerRepository = {
  async getByEmail(email) {
    const { data, error } = await supabase
      .from('customers')
      .select('*')
      .eq('email', email)
      .maybeSingle();
    if (error) throw error;
    return data;
  },

  async upsert(customer) {
    const { data, error } = await supabase
      .from('customers')
      .upsert(customer, { onConflict: 'email' })
      .select()
      .single();
    if (error) throw error;
    return data;
  }
};

// --- 3. ORDER REPOSITORY ---
export const orderRepository = {
  async getAll() {
    const { data, error } = await supabase
      .from('orders')
      .select('*, customers(*)')
      .order('date', { ascending: false });
    if (error) throw error;
    return data || [];
  },

  async create(order, cartItems = []) {
    // Ya no generamos ID aleatorio aquí.
    // Dejamos que Supabase genere order_number consecutivo
    // y su trigger genere order_id_custom como JBS-XXXX.

    const itemsToProcess = (cartItems && cartItems.length > 0) ? cartItems : (order.items || []);
    
    // Validación preventiva de stock en base de datos para pedidos normales (sin layaway_id)
    if (!order.idempotencyKey && !order.layaway_id && itemsToProcess.length > 0) {
      const productIds = itemsToProcess
        .map(item => item.id || item.product_id || item.productId || item.product?.id)
        .filter(Boolean);

      if (productIds.length > 0) {
        const { data: dbProducts, error: prodErr } = await supabase
          .from('products_public')
          .select('id, name, stock')
          .in('id', productIds);

        if (prodErr) throw prodErr;

        if (dbProducts && dbProducts.length > 0) {
          for (const item of itemsToProcess) {
            const finalId = item.id || item.product_id || item.productId || item.product?.id;
            const dbProd = dbProducts.find(p => p.id === finalId);
            if (dbProd) {
              const requestedQty = Number(item.quantity) || 1;
              const availableStock = Number(dbProd.stock) || 0;
              if (requestedQty > availableStock) {
                throw new Error(`El producto "${dbProd.name || item.name || 'Producto'}" no cuenta con suficiente stock disponible.`);
              }
            }
          }
        }
      }
    }

    // Mapeamos explícitamente para asegurar que el JSONB contenga id y product_id al nivel raíz con UUID
    const formattedItems = itemsToProcess.map(item => {
      const finalId = item.id || item.product_id || item.productId || item.product?.id;
      
      if (!finalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(finalId)) {
        console.error("Error en item de carrito sin ID válido:", item);
        throw new Error(`El producto "${item.name || item.product?.name || 'Desconocido'}" no tiene un ID UUID válido.`);
      }

      const parsedQty = Number(item.quantity) || 1;
      if (parsedQty <= 0 || !Number.isInteger(parsedQty)) {
        throw new Error(`La cantidad para "${item.name || item.product?.name || 'Producto'}" debe ser un entero positivo mayor a 0.`);
      }

      const parsedPrice = Number(item.price || item.product?.discountPrice || item.product?.sellingPrice) || 0;

      return {
        id: finalId,
        product_id: finalId,
        productId: finalId, // Compatibilidad camelCase
        name: item.name || item.product_name || item.product?.name || 'Producto',
        sku: item.sku || item.product_sku || item.product?.sku || '',
        price: parsedPrice,
        quantity: parsedQty,
        total: parsedPrice * parsedQty,
        image_url: item.image_url || item.imageUrl || item.product?.imageUrl || '',
        wrap_gift: Boolean(item.wrap_gift)
      };
    });

    const payload = {
      ...order,
      items: formattedItems
    };

    // Creación atómica mediante RPC segura de PostgreSQL (Cálculo oficial de importes en el servidor)
    const { data: rpcOrder, error: rpcError } = await supabase
      .rpc('create_order_atomic', { order_data: payload });

    if (rpcError) {
      // Si la función RPC no existe en la BD (PGRST202 / 42883), no recurrir a inserción directa en producción
      const isRpcMissing = rpcError.code === 'PGRST202' || rpcError.code === '42883';
      if (isRpcMissing) {
        throw new Error('El servicio seguro de procesamiento de pedidos (create_order_atomic) no está disponible en la base de datos. Por favor contacta con soporte técnico.');
      }
      throw rpcError;
    }

    if (!rpcOrder) {
      throw new Error('No se recibió confirmación del pedido desde la base de datos.');
    }

    return typeof rpcOrder === 'string' ? JSON.parse(rpcOrder) : rpcOrder;
  },

  async trashAtomic(order, action) {
    const { error } = await supabase.rpc('trash_order_atomic', {
      p_id: order.id,
      p_revision: order.inventory_revision,
      p_action: action
    });
    if (error) throw error;
    dataCache.invalidate('orders');
  },

  async updateAtomic(order, patch) {
    const { data, error } = await supabase.rpc('update_order_atomic', {
      p_id: order.id,
      p_revision: order.inventory_revision,
      p_patch: patch
    }).single();
    if (error) throw error;
    for (const prefix of ['orders', 'products', 'product:', 'catalog', 'layaways']) {
      dataCache.invalidate(prefix);
    }
    return data;
  }
};

// --- 4. UTILITY / GLOBAL REPOSITORY ---
export const db = {
  // Mantener compatibilidad con llamadas genéricas si es necesario
  async getAll(collection, { forceRefresh = false, bypassCache = false } = {}) {
    const isStaticCollection = ['main_sections', 'categories', 'payment_methods', 'delivery_methods', 'coupons'].includes(collection);
    
    if (isStaticCollection && !bypassCache) {
      return dataCache.fetchWithCache(`collection:${collection}`, async () => {
        let query = supabase.from(collection).select('*');
        if (collection === 'categories') {
          query = query.order('name');
        }
        const { data, error } = await query;
        if (error) throw error;
        return data || [];
      }, { ttl: CACHE_TTL.STATIC_CONFIG, forceRefresh });
    }

    let query = supabase.from(collection).select('*');
    if (collection === 'layaways') {
      query = query.order('created_at', { ascending: false });
    } else if (collection === 'categories') {
      query = query.order('name');
    }
    const { data, error } = await query;
    if (error) throw error;
    return data;
  },

  async insert(collection, item) {
    const { data, error } = await supabase.from(collection).insert([item]).select().single();
    if (error) throw error;
    dataCache.invalidate(`collection:${collection}`);
    dataCache.invalidate(collection);
    return data;
  },

  async update(collection, id, updates) {
    if (collection === 'products' && updates.updated_at !== undefined) {
      delete updates.updated_at;
    }
    const { data, error } = await supabase.from(collection).update(updates).eq('id', id).select().single();
    if (error) throw error;
    dataCache.invalidate(`collection:${collection}`);
    dataCache.invalidate(collection);
    return data;
  },

  async delete(collection, id) {
    const { error } = await supabase.from(collection).delete().eq('id', id);
    if (error) throw error;
    dataCache.invalidate(`collection:${collection}`);
    dataCache.invalidate(collection);
    return true;
  },

  async updateStoreInfo(updates) {
    const { data, error } = await supabase
      .from('store_info')
      .update(updates)
      .eq('id', 1)
      .select()
      .single();
    if (error) throw error;
    dataCache.invalidate('store_info');
    return data;
  },

  async getStoreInfo({ forceRefresh = false } = {}) {
    return dataCache.fetchWithCache('store_info', async () => {
      const { data, error } = await supabase
        .from('store_info')
        .select(PUBLIC_STORE_INFO_FIELDS)
        .eq('id', 1)
        .single();
      if (error) return null;
      return data;
    }, { ttl: CACHE_TTL.STATIC_CONFIG, forceRefresh });
  },

  async getCategories({ forceRefresh = false } = {}) {
    return dataCache.fetchWithCache('collection:categories', async () => {
      const { data, error } = await supabase
        .from('categories')
        .select('*')
        .order('name');
      if (error) throw error;
      return data || [];
    }, { ttl: CACHE_TTL.STATIC_CONFIG, forceRefresh });
  },

  async uploadFile(bucket, path, file) {
    if (!isStorageBucketAllowed(bucket)) {
      throw new Error(`Bucket de almacenamiento no permitido: '${bucket}'`);
    }

    const cleanPath = sanitizeStoragePath(path);
    const validation = validateStorageFile(file);
    if (!validation.valid) {
      throw new Error(validation.error);
    }

    let { data, error } = await supabase.storage
      .from(bucket)
      .upload(cleanPath, file, { upsert: true });
      
    // Fallback: Si el upsert falla por políticas de seguridad (ej. falta permiso de UPDATE), 
    // intentamos una subida normal (insert puro) por si el archivo no existía.
    if (error && error.message && error.message.includes('row-level security')) {
      console.warn('Upsert failed due to RLS, attempting standard insert...', error);
      const fallbackResult = await supabase.storage
        .from(bucket)
        .upload(cleanPath, file, { upsert: false });
      data = fallbackResult.data;
      error = fallbackResult.error;
    }

    if (error) throw error;
    
    const { data: { publicUrl } } = supabase.storage.from(bucket).getPublicUrl(data.path);
    return `${publicUrl}?t=${Date.now()}`;
  },

  async deleteFile(bucket, paths) {
    if (!isStorageBucketAllowed(bucket)) {
      throw new Error(`Bucket de almacenamiento no permitido: '${bucket}'`);
    }
    const pathList = Array.isArray(paths) ? paths : [paths];
    const cleanPaths = pathList.map(p => sanitizeStoragePath(p));
    const { data, error } = await supabase.storage.from(bucket).remove(cleanPaths);
    if (error) throw error;
    return data;
  },

  async createOrder(order, cartItems) {
    return orderRepository.create(order, cartItems);
  },

  async validateCoupon(code, context = {}) {
    return couponRepository.validate(code, context);
  }
};

export const createOrder = (order, cartItems) => orderRepository.create(order, cartItems);

// --- 4b. COUPON REPOSITORY ---
export const couponRepository = {
  async validate(code, context = {}) {
    if (!code || typeof code !== 'string' || !code.trim()) {
      return { valid: false, message: 'Código de cupón no especificado.' };
    }
    const cleanCode = code.trim().toUpperCase();
    const { data, error } = await supabase.rpc('validate_coupon', {
      p_code: cleanCode,
      p_context: context
    });
    if (error) {
      console.error('Error validating coupon via RPC:', error);
      return { valid: false, message: 'Error al validar el cupón.' };
    }
    return data;
  }
};


// --- 5. LAYAWAY REPOSITORY ---
export const layawayRepository = {
  async create(layawayData, itemsData) {
    if (!itemsData || itemsData.length === 0) {
      throw new Error("El apartado debe contener al menos un producto.");
    }

    const formattedItems = itemsData.map(item => {
      const finalId = item.product?.id || item.product_id || item.id;
      if (!finalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(finalId)) {
        throw new Error(`El producto "${item.product?.name || 'Desconocido'}" no tiene un ID UUID válido.`);
      }
      return {
        product_id: finalId,
        quantity: Number(item.quantity || item.quantity_reserved) || 1
      };
    });

    const { data, error } = await supabase.rpc('create_layaway_atomic', {
      p_layaway_data: layawayData,
      p_items_data: formattedItems
    });

    if (error) throw error;
    return data;
  },

  async getPublicByCode(code) {
    if (!code || typeof code !== 'string' || !code.trim()) return null;
    const cleanCode = code.trim().toUpperCase();
    const { data, error } = await supabase.rpc('get_public_layaway_by_code', {
      p_code: cleanCode
    });
    if (error) throw error;
    return data;
  },

  async getByCode(code) {
    return this.getPublicByCode(code);
  },

  async getLayaways() {
    const { data, error } = await supabase
      .from('layaways')
      .select('*, layaway_items(*, products(*))')
      .order('created_at', { ascending: false });
    if (error) {
      console.error("Supabase getLayaways Error:", error);
      throw error;
    }
    return data || [];
  },

  async updateLayaway(layawayId, updates) {
    const { data, error } = await supabase
      .from('layaways')
      .update(updates)
      .eq('id', layawayId)
      .select()
      .single();
    if (error) throw error;
    return data;
  },

  async cancelLayaway(layawayId) {
    // 1. Cambiar estado a 'Cancelado'
    // IMPORTANTE: La base de datos de Supabase ya tiene un trigger (trg_layaway_status_update)
    // que se activa al cambiar de 'active' a 'cancelled' o 'expired' 
    // y reintegra automáticamente el inventario de layaway_items a products.
    // NO debemos reintegrar el inventario manualmente aquí para evitar duplicación.
    const { data, error } = await supabase
      .from('layaways')
      .update({ status: 'cancelled' })
      .eq('id', layawayId)
      .select()
      .single();
    
    if (error) throw error;

    return data;
  },

  async addLayawayItem(layawayId, productId, quantity) {
    const { data, error } = await supabase
      .from('layaway_items')
      .insert([{
        layaway_id: layawayId,
        product_id: productId,
        quantity_reserved: quantity,
        quantity_bought: 0
      }])
      .select()
      .single();
    if (error) throw error;
    return data;
  },

  async updateLayawayItemQty(itemId, quantityReserved) {
    const { data, error } = await supabase
      .from('layaway_items')
      .update({ quantity_reserved: quantityReserved })
      .eq('id', itemId)
      .select()
      .single();
    if (error) throw error;
    return data;
  },

  async removeLayawayItem(itemId) {
    const { error } = await supabase
      .from('layaway_items')
      .delete()
      .eq('id', itemId);
    if (error) throw error;
  }
};

export const deleteLayaway = async (layawayId) => {
  // Eliminar primero los ítems asociados
  const { error: itemsError } = await supabase
    .from('layaway_items')
    .delete()
    .eq('layaway_id', layawayId);
  
  if (itemsError) throw itemsError;

  // Eliminar el registro principal
  const { error: layawayError } = await supabase
    .from('layaways')
    .delete()
    .eq('id', layawayId);

  if (layawayError) throw layawayError;
  return true;
};

// --- 6. USER ROLES REPOSITORY & INVITATION ---
export const inviteUser = async (email, role, permissions) => {
  const { data, error } = await supabase.functions.invoke('invite-user', {
    body: { email, role, permissions }
  });
  if (error) throw error;
  if (data?.error) throw new Error(data.error);
  return data;
};

export const userRepository = {
  async getUsers() {
    const { data, error } = await supabase
      .from('user_roles')
      .select('*')
      .order('created_at', { ascending: false });
    if (error) throw error;
    return data || [];
  },

  async inviteUser(email, role, permissions) {
    return inviteUser(email, role, permissions);
  },

  async updateUserRole(userId, role, permissions) {
    const { data, error } = await supabase
      .from('user_roles')
      .update({ role, permissions })
      .eq('user_id', userId)
      .select()
      .single();
    if (error) throw error;
    return data;
  },

  async deleteUserAccess(userId) {
    const { error: dbError } = await supabase
      .from('user_roles')
      .delete()
      .eq('user_id', userId);
    if (dbError) throw dbError;
    return true;
  }
};

// --- 7. ADMIN AUDIT LOG REPOSITORY (READ-ONLY, MFA AAL2 ENFORCED ON SERVER) ---
export const adminAuditRepository = {
  async getPage({
    dateFrom = null,
    dateTo = null,
    actorId = null,
    action = 'ALL',
    entityType = 'ALL',
    outcome = 'ALL',
    page = 0,
    limit = 25
  } = {}) {
    const { data, error } = await supabase.rpc('get_admin_audit_log_page', {
      p_date_from: dateFrom || null,
      p_date_to: dateTo || null,
      p_actor_id: actorId || null,
      p_action: action || 'ALL',
      p_entity_type: entityType || 'ALL',
      p_outcome: outcome || 'ALL',
      p_page: page,
      p_limit: limit
    });
    if (error) throw error;
    return data || { rows: [], total: 0, page, limit };
  }
};

// --- 8. SALES & PROFITABILITY METRICS REPOSITORY (ADMIN AAL2 ENFORCED ON SERVER) ---
export const salesMetricsRepository = {
  async getProfitabilityMetrics(startDate, endDate) {
    const pStart = startDate instanceof Date ? startDate.toISOString() : startDate;
    const pEnd = endDate instanceof Date ? endDate.toISOString() : endDate;
    const { data, error } = await supabase.rpc('get_sales_profitability_metrics', {
      p_start: pStart,
      p_end: pEnd
    });
    if (error) throw error;
    return data || null;
  }
};

