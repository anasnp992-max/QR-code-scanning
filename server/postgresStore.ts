import { and, desc, eq } from 'drizzle-orm';
import {
  getPostgresConfigIssue,
  getPostgresDb,
  getPostgresPool,
  isPostgresConfigured,
  isSupabaseUrl,
} from '../src/db/index.ts';
import {
  kvCollections,
  orders,
  rbacState,
} from '../src/db/schema.ts';

export { isPostgresConfigured };

export interface PostgresStatus {
  configured: boolean;
  connected: boolean;
  engine: 'postgresql' | 'sqlite_fallback';
  provider?: 'supabase' | 'postgresql';
  message?: string;
}

let pgUnavailableUntilMs = 0;

function recordPgFailure(context: string, err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  const isDnsError = /ENOTFOUND|EAI_AGAIN|ECONNREFUSED/i.test(msg);
  const cooldownMs = isDnsError ? 5 * 60_000 : 30_000;
  const shouldLog = Date.now() >= pgUnavailableUntilMs;
  pgUnavailableUntilMs = Date.now() + cooldownMs;
  if (shouldLog) {
    console.warn(`[postgres] ${context} unavailable (${msg}); using SQLite fallback.`);
  }
}

export async function getPostgresStatus(): Promise<PostgresStatus> {
  const issue = getPostgresConfigIssue();
  if (issue) {
    return {
      configured: false,
      connected: false,
      engine: 'sqlite_fallback',
      ...(process.env.DATABASE_URL?.trim() ? { message: issue } : {}),
    };
  }
  const provider: 'supabase' | 'postgresql' = isSupabaseUrl() ? 'supabase' : 'postgresql';
  const pool = getPostgresPool();
  if (!pool) {
    return { configured: false, connected: false, engine: 'sqlite_fallback' };
  }
  try {
    await pool.query('SELECT 1');
    pgUnavailableUntilMs = 0;
    return { configured: true, connected: true, engine: 'postgresql', provider };
  } catch (err) {
    recordPgFailure('Health check', err);
    return { configured: true, connected: false, engine: 'sqlite_fallback', provider };
  }
}

export async function ensurePostgresSchema(): Promise<{ ok: boolean }> {
  const issue = getPostgresConfigIssue();
  if (issue) {
    throw new Error(issue);
  }
  const pool = getPostgresPool();
  if (!pool) {
    throw new Error('PostgreSQL database is not configured.');
  }
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS kv_collections (
        collection TEXT NOT NULL,
        doc_id TEXT NOT NULL,
        payload_json JSONB NOT NULL,
        updated_at BIGINT NOT NULL,
        PRIMARY KEY (collection, doc_id)
      );
      CREATE INDEX IF NOT EXISTS idx_pg_kv_collection_updated
        ON kv_collections (collection, updated_at DESC);

      CREATE TABLE IF NOT EXISTS rbac_state (
        key TEXT PRIMARY KEY,
        payload_json JSONB NOT NULL,
        updated_at BIGINT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY,
        restaurant_id TEXT NOT NULL,
        branch_id TEXT,
        order_number TEXT NOT NULL,
        table_id TEXT NOT NULL,
        table_number TEXT NOT NULL,
        customer_id TEXT NOT NULL,
        customer_name TEXT NOT NULL,
        customer_phone TEXT,
        whatsapp_updates_consent BOOLEAN NOT NULL DEFAULT FALSE,
        whatsapp_consent_at TEXT,
        status TEXT NOT NULL,
        payment_status TEXT NOT NULL DEFAULT 'unpaid',
        subtotal DOUBLE PRECISION NOT NULL,
        tax_amount DOUBLE PRECISION NOT NULL,
        discount_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
        total_amount DOUBLE PRECISION NOT NULL,
        paid_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
        source TEXT NOT NULL,
        payload_json JSONB NOT NULL,
        created_at_ms BIGINT NOT NULL,
        updated_at_ms BIGINT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_pg_orders_tenant_created
        ON orders (restaurant_id, created_at_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_pg_orders_tenant_status
        ON orders (restaurant_id, status);

      CREATE TABLE IF NOT EXISTS customers (
        id TEXT PRIMARY KEY,
        restaurant_id TEXT NOT NULL,
        customer_name TEXT NOT NULL,
        country_code TEXT NOT NULL DEFAULT '+91',
        mobile_raw TEXT NOT NULL,
        mobile_e164 TEXT NOT NULL,
        whatsapp_raw TEXT,
        whatsapp_e164 TEXT,
        email TEXT,
        birthday_mmdd TEXT,
        first_order_at_ms BIGINT,
        last_order_at_ms BIGINT,
        total_orders INTEGER NOT NULL DEFAULT 0,
        total_spending DOUBLE PRECISION NOT NULL DEFAULT 0,
        avg_order_value DOUBLE PRECISION NOT NULL DEFAULT 0,
        transactional_consent BOOLEAN NOT NULL DEFAULT FALSE,
        marketing_consent BOOLEAN NOT NULL DEFAULT FALSE,
        consent_version TEXT,
        consent_source TEXT,
        consent_updated_at_ms BIGINT,
        status TEXT NOT NULL DEFAULT 'active',
        favorite_items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        notes TEXT,
        created_at_ms BIGINT NOT NULL,
        updated_at_ms BIGINT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_pg_customers_tenant_mobile
        ON customers (restaurant_id, mobile_e164);
      CREATE INDEX IF NOT EXISTS idx_pg_customers_tenant_whatsapp
        ON customers (restaurant_id, whatsapp_e164);
      CREATE INDEX IF NOT EXISTS idx_pg_customers_tenant_last_order
        ON customers (restaurant_id, last_order_at_ms DESC);

      CREATE TABLE IF NOT EXISTS customer_consents (
        id TEXT PRIMARY KEY,
        restaurant_id TEXT NOT NULL,
        customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        consent_type TEXT NOT NULL,
        status TEXT NOT NULL,
        consent_version TEXT NOT NULL,
        consent_source TEXT NOT NULL,
        consent_text_snapshot TEXT,
        phone_e164 TEXT NOT NULL,
        created_at_ms BIGINT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_pg_consents_customer_created
        ON customer_consents (restaurant_id, customer_id, created_at_ms DESC);

      CREATE TABLE IF NOT EXISTS customer_order_history (
        id TEXT PRIMARY KEY,
        restaurant_id TEXT NOT NULL,
        customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        order_id TEXT NOT NULL,
        order_number TEXT NOT NULL,
        branch_id TEXT,
        order_status TEXT NOT NULL,
        payment_status TEXT NOT NULL,
        subtotal DOUBLE PRECISION NOT NULL,
        discount_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
        tax_amount DOUBLE PRECISION NOT NULL,
        total_amount DOUBLE PRECISION NOT NULL,
        items_json JSONB NOT NULL,
        campaign_id TEXT,
        attribution_type TEXT NOT NULL DEFAULT 'organic',
        ordered_at_ms BIGINT NOT NULL,
        updated_at_ms BIGINT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_pg_coh_tenant_order
        ON customer_order_history (restaurant_id, order_id);
      CREATE INDEX IF NOT EXISTS idx_pg_coh_customer_ordered
        ON customer_order_history (restaurant_id, customer_id, ordered_at_ms DESC);

      CREATE TABLE IF NOT EXISTS loyalty_settings (
        restaurant_id TEXT PRIMARY KEY,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        spend_unit_amount DOUBLE PRECISION NOT NULL DEFAULT 100,
        points_per_unit INTEGER NOT NULL DEFAULT 5,
        redeem_points_unit INTEGER NOT NULL DEFAULT 100,
        redeem_discount_amount DOUBLE PRECISION NOT NULL DEFAULT 20,
        min_redeem_points INTEGER NOT NULL DEFAULT 100,
        welcome_bonus_points INTEGER NOT NULL DEFAULT 25,
        milestone_order_count INTEGER NOT NULL DEFAULT 5,
        milestone_bonus_points INTEGER NOT NULL DEFAULT 50,
        points_expiry_days INTEGER NOT NULL DEFAULT 365,
        updated_at_ms BIGINT NOT NULL,
        updated_by TEXT
      );

      CREATE TABLE IF NOT EXISTS loyalty_accounts (
        customer_id TEXT PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
        restaurant_id TEXT NOT NULL,
        points_balance INTEGER NOT NULL DEFAULT 0 CHECK (points_balance >= 0),
        lifetime_earned INTEGER NOT NULL DEFAULT 0,
        lifetime_redeemed INTEGER NOT NULL DEFAULT 0,
        lifetime_reversed INTEGER NOT NULL DEFAULT 0,
        tier TEXT NOT NULL DEFAULT 'Bronze',
        updated_at_ms BIGINT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_pg_loyalty_tenant_balance
        ON loyalty_accounts (restaurant_id, points_balance DESC);

      CREATE TABLE IF NOT EXISTS loyalty_transactions (
        id TEXT PRIMARY KEY,
        restaurant_id TEXT NOT NULL,
        customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        order_id TEXT,
        tx_type TEXT NOT NULL,
        points_delta INTEGER NOT NULL,
        balance_after INTEGER NOT NULL,
        idempotency_key TEXT NOT NULL,
        expires_at_ms BIGINT,
        summary TEXT NOT NULL,
        actor_id TEXT,
        created_at_ms BIGINT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_pg_loyalty_tx_idem
        ON loyalty_transactions (restaurant_id, idempotency_key);

      CREATE TABLE IF NOT EXISTS coupons (
        id TEXT PRIMARY KEY,
        restaurant_id TEXT NOT NULL,
        code TEXT NOT NULL,
        title TEXT NOT NULL,
        discount_type TEXT NOT NULL,
        discount_value DOUBLE PRECISION NOT NULL,
        min_order_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
        max_discount_amount DOUBLE PRECISION,
        usage_limit_total INTEGER,
        usage_limit_per_customer INTEGER NOT NULL DEFAULT 1,
        used_count INTEGER NOT NULL DEFAULT 0,
        valid_from_ms BIGINT,
        valid_until_ms BIGINT,
        target_segment TEXT,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at_ms BIGINT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_pg_coupons_tenant_code
        ON coupons (restaurant_id, code);

      CREATE TABLE IF NOT EXISTS coupon_redemptions (
        id TEXT PRIMARY KEY,
        restaurant_id TEXT NOT NULL,
        coupon_id TEXT NOT NULL REFERENCES coupons(id) ON DELETE CASCADE,
        customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        order_id TEXT NOT NULL,
        discount_applied DOUBLE PRECISION NOT NULL,
        status TEXT NOT NULL DEFAULT 'applied',
        redeemed_at_ms BIGINT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_pg_coupon_redemption_order
        ON coupon_redemptions (restaurant_id, coupon_id, order_id);

      CREATE TABLE IF NOT EXISTS whatsapp_settings (
        restaurant_id TEXT PRIMARY KEY,
        enabled BOOLEAN NOT NULL DEFAULT FALSE,
        phone_number_id TEXT,
        waba_id TEXT,
        graph_api_version TEXT NOT NULL DEFAULT 'v22.0',
        encrypted_access_token TEXT,
        encrypted_app_secret TEXT,
        encrypted_webhook_verify_token TEXT,
        last_health_status TEXT,
        last_health_checked_at_ms BIGINT,
        updated_at_ms BIGINT NOT NULL,
        updated_by TEXT
      );

      CREATE TABLE IF NOT EXISTS whatsapp_templates (
        id TEXT PRIMARY KEY,
        restaurant_id TEXT NOT NULL,
        template_name TEXT NOT NULL,
        language TEXT NOT NULL DEFAULT 'en',
        category TEXT NOT NULL,
        event_key TEXT,
        body_preview TEXT NOT NULL,
        variables_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        approval_status TEXT NOT NULL DEFAULT 'pending',
        active BOOLEAN NOT NULL DEFAULT TRUE,
        updated_at_ms BIGINT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_pg_wa_templates_key
        ON whatsapp_templates (restaurant_id, template_name, language);

      CREATE TABLE IF NOT EXISTS whatsapp_campaigns (
        id TEXT PRIMARY KEY,
        restaurant_id TEXT NOT NULL,
        name TEXT NOT NULL,
        campaign_type TEXT NOT NULL,
        template_id TEXT REFERENCES whatsapp_templates(id) ON DELETE SET NULL,
        segment_filter_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        scheduled_for_ms BIGINT,
        status TEXT NOT NULL DEFAULT 'draft',
        estimated_audience INTEGER NOT NULL DEFAULT 0,
        sent_count INTEGER NOT NULL DEFAULT 0,
        delivered_count INTEGER NOT NULL DEFAULT 0,
        read_count INTEGER NOT NULL DEFAULT 0,
        failed_count INTEGER NOT NULL DEFAULT 0,
        converted_orders INTEGER NOT NULL DEFAULT 0,
        attributed_revenue DOUBLE PRECISION NOT NULL DEFAULT 0,
        created_by TEXT,
        approved_by TEXT,
        created_at_ms BIGINT NOT NULL,
        launched_at_ms BIGINT
      );
      CREATE INDEX IF NOT EXISTS idx_pg_wa_campaigns_status
        ON whatsapp_campaigns (restaurant_id, status, scheduled_for_ms);

      CREATE TABLE IF NOT EXISTS whatsapp_campaign_recipients (
        id TEXT PRIMARY KEY,
        restaurant_id TEXT NOT NULL,
        campaign_id TEXT NOT NULL REFERENCES whatsapp_campaigns(id) ON DELETE CASCADE,
        customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        whatsapp_e164 TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        provider_message_id TEXT,
        error_code TEXT,
        error_message TEXT,
        sent_at_ms BIGINT,
        delivered_at_ms BIGINT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_pg_wa_campaign_recipient
        ON whatsapp_campaign_recipients (campaign_id, customer_id);

      CREATE TABLE IF NOT EXISTS whatsapp_message_logs (
        id TEXT PRIMARY KEY,
        restaurant_id TEXT NOT NULL,
        customer_id TEXT,
        order_id TEXT,
        campaign_id TEXT,
        direction TEXT NOT NULL DEFAULT 'outbound',
        message_category TEXT NOT NULL,
        event_key TEXT,
        template_name TEXT,
        to_e164 TEXT NOT NULL,
        provider_message_id TEXT,
        status TEXT NOT NULL DEFAULT 'queued',
        attempt_count INTEGER NOT NULL DEFAULT 0,
        idempotency_key TEXT NOT NULL,
        error_summary TEXT,
        created_at_ms BIGINT NOT NULL,
        updated_at_ms BIGINT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_pg_wa_msg_idem
        ON whatsapp_message_logs (restaurant_id, idempotency_key);
      CREATE INDEX IF NOT EXISTS idx_pg_wa_msg_provider
        ON whatsapp_message_logs (provider_message_id);

      CREATE TABLE IF NOT EXISTS whatsapp_automation_rules (
        id TEXT PRIMARY KEY,
        restaurant_id TEXT NOT NULL,
        rule_key TEXT NOT NULL,
        title TEXT NOT NULL,
        enabled BOOLEAN NOT NULL DEFAULT FALSE,
        template_id TEXT REFERENCES whatsapp_templates(id) ON DELETE SET NULL,
        cooldown_hours INTEGER NOT NULL DEFAULT 24,
        max_per_customer_per_30d INTEGER NOT NULL DEFAULT 4,
        config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        last_run_at_ms BIGINT,
        updated_at_ms BIGINT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_pg_wa_auto_rule
        ON whatsapp_automation_rules (restaurant_id, rule_key);

      CREATE TABLE IF NOT EXISTS whatsapp_suppression_list (
        id TEXT PRIMARY KEY,
        restaurant_id TEXT NOT NULL,
        whatsapp_e164 TEXT NOT NULL,
        reason TEXT NOT NULL,
        source TEXT NOT NULL,
        created_at_ms BIGINT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_pg_wa_suppression
        ON whatsapp_suppression_list (restaurant_id, whatsapp_e164);

      CREATE TABLE IF NOT EXISTS customer_self_service_tokens (
        id TEXT PRIMARY KEY,
        restaurant_id TEXT NOT NULL,
        customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL,
        expires_at_ms BIGINT NOT NULL,
        revoked_at_ms BIGINT,
        created_at_ms BIGINT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_pg_css_token_hash
        ON customer_self_service_tokens (token_hash);
    `);
    pgUnavailableUntilMs = 0;
    return { ok: true };
  } catch (err) {
    recordPgFailure('Schema initialization', err);
    throw new Error('Failed to initialize PostgreSQL schema.', { cause: err });
  }
}

export async function upsertPgDoc(
  collection: string,
  docId: string,
  payload: unknown,
): Promise<boolean> {
  if (Date.now() < pgUnavailableUntilMs) return false;
  const db = getPostgresDb();
  if (!db) return false;
  const now = Date.now();
  try {
    await db
      .insert(kvCollections)
      .values({ collection, docId: docId.slice(0, 160), payloadJson: payload, updatedAt: now })
      .onConflictDoUpdate({
        target: [kvCollections.collection, kvCollections.docId],
        set: { payloadJson: payload, updatedAt: now },
      });
    return true;
  } catch (err) {
    recordPgFailure(`upsertPgDoc(${collection}/${docId})`, err);
    return false;
  }
}

export async function deletePgDoc(collection: string, docId: string): Promise<boolean> {
  if (Date.now() < pgUnavailableUntilMs) return false;
  const db = getPostgresDb();
  if (!db) return false;
  try {
    await db
      .delete(kvCollections)
      .where(and(eq(kvCollections.collection, collection), eq(kvCollections.docId, docId)));
    return true;
  } catch (err) {
    recordPgFailure(`deletePgDoc(${collection}/${docId})`, err);
    return false;
  }
}

export async function listPgDocs<T = Record<string, unknown>>(collection: string): Promise<T[]> {
  if (Date.now() < pgUnavailableUntilMs) return [];
  const db = getPostgresDb();
  if (!db) return [];
  try {
    const rows = await db
      .select({ payloadJson: kvCollections.payloadJson })
      .from(kvCollections)
      .where(eq(kvCollections.collection, collection))
      .orderBy(desc(kvCollections.updatedAt))
      .limit(5000);
    return rows.map((r) => r.payloadJson as T);
  } catch (err) {
    recordPgFailure(`listPgDocs(${collection})`, err);
    return [];
  }
}

export async function upsertPgRbacState(key: string, payload: unknown): Promise<boolean> {
  if (Date.now() < pgUnavailableUntilMs) return false;
  const db = getPostgresDb();
  if (!db) return false;
  try {
    await db
      .insert(rbacState)
      .values({ key, payloadJson: payload, updatedAt: Date.now() })
      .onConflictDoUpdate({
        target: rbacState.key,
        set: { payloadJson: payload, updatedAt: Date.now() },
      });
    return true;
  } catch (err) {
    recordPgFailure(`upsertPgRbacState(${key})`, err);
    return false;
  }
}

export async function syncOrderToPostgres(order: {
  id: string;
  restaurantId: string;
  branchId?: string;
  orderNumber: string;
  tableId: string;
  tableNumber: string;
  customerId: string;
  customerName: string;
  customerPhone?: string;
  whatsappUpdatesConsent?: boolean;
  whatsappConsentAt?: string;
  status: string;
  paymentStatus: string;
  subtotal: number;
  taxAmount: number;
  discountAmount?: number;
  totalAmount: number;
  paidAmount: number;
  source: string;
  items: unknown[];
  createdAtMs: number;
}): Promise<boolean> {
  if (Date.now() < pgUnavailableUntilMs) return false;
  const db = getPostgresDb();
  if (!db) return false;
  const now = Date.now();
  try {
    await db
      .insert(orders)
      .values({
        id: order.id,
        restaurantId: order.restaurantId,
        branchId: order.branchId ?? null,
        orderNumber: order.orderNumber,
        tableId: order.tableId,
        tableNumber: order.tableNumber,
        customerId: order.customerId,
        customerName: order.customerName,
        customerPhone: order.customerPhone ?? null,
        whatsappUpdatesConsent: Boolean(order.whatsappUpdatesConsent),
        whatsappConsentAt: order.whatsappConsentAt ?? null,
        status: order.status,
        paymentStatus: order.paymentStatus,
        subtotal: order.subtotal,
        taxAmount: order.taxAmount,
        discountAmount: order.discountAmount ?? 0,
        totalAmount: order.totalAmount,
        paidAmount: order.paidAmount,
        source: order.source,
        payloadJson: order,
        createdAtMs: order.createdAtMs,
        updatedAtMs: now,
      })
      .onConflictDoUpdate({
        target: orders.id,
        set: {
          status: order.status,
          paymentStatus: order.paymentStatus,
          paidAmount: order.paidAmount,
          payloadJson: order,
          updatedAtMs: now,
        },
      });
    return true;
  } catch (err) {
    recordPgFailure('syncOrderToPostgres', err);
    return false;
  }
}
