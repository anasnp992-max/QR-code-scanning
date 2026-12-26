-- DineFlow Restaurant Management & WhatsApp CRM Schema for Supabase (PostgreSQL)
-- Run this entire script once in: Supabase Dashboard -> SQL Editor -> New Query -> Run
-- It is idempotent (safe to re-run).

-- ---------- Core Multi-Tenant Store & RBAC ----------

CREATE TABLE IF NOT EXISTS public.kv_collections (
  collection TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  payload_json JSONB NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (collection, doc_id)
);
CREATE INDEX IF NOT EXISTS idx_pg_kv_collection_updated
  ON public.kv_collections (collection, updated_at DESC);

CREATE TABLE IF NOT EXISTS public.rbac_state (
  key TEXT PRIMARY KEY,
  payload_json JSONB NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.orders (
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
  ON public.orders (restaurant_id, created_at_ms DESC);
CREATE INDEX IF NOT EXISTS idx_pg_orders_tenant_status
  ON public.orders (restaurant_id, status);

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS order_type TEXT NOT NULL DEFAULT 'dine_in';
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS delivery_status TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS takeaway_status TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS delivery_charge DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS pickup_pin TEXT;
CREATE INDEX IF NOT EXISTS idx_pg_orders_tenant_type
  ON public.orders (restaurant_id, order_type, created_at_ms DESC);

-- ---------- Customer CRM, Consents & Loyalty ----------

CREATE TABLE IF NOT EXISTS public.customers (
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
  ON public.customers (restaurant_id, mobile_e164);
CREATE INDEX IF NOT EXISTS idx_pg_customers_tenant_whatsapp
  ON public.customers (restaurant_id, whatsapp_e164);
CREATE INDEX IF NOT EXISTS idx_pg_customers_tenant_last_order
  ON public.customers (restaurant_id, last_order_at_ms DESC);

CREATE TABLE IF NOT EXISTS public.customer_consents (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL,
  customer_id TEXT NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  consent_type TEXT NOT NULL,
  status TEXT NOT NULL,
  consent_version TEXT NOT NULL,
  consent_source TEXT NOT NULL,
  consent_text_snapshot TEXT,
  phone_e164 TEXT NOT NULL,
  created_at_ms BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pg_consents_customer_created
  ON public.customer_consents (restaurant_id, customer_id, created_at_ms DESC);

CREATE TABLE IF NOT EXISTS public.customer_order_history (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL,
  customer_id TEXT NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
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
  ON public.customer_order_history (restaurant_id, order_id);
CREATE INDEX IF NOT EXISTS idx_pg_coh_customer_ordered
  ON public.customer_order_history (restaurant_id, customer_id, ordered_at_ms DESC);

CREATE TABLE IF NOT EXISTS public.loyalty_settings (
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

CREATE TABLE IF NOT EXISTS public.loyalty_accounts (
  customer_id TEXT PRIMARY KEY REFERENCES public.customers(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL,
  points_balance INTEGER NOT NULL DEFAULT 0 CHECK (points_balance >= 0),
  lifetime_earned INTEGER NOT NULL DEFAULT 0,
  lifetime_redeemed INTEGER NOT NULL DEFAULT 0,
  lifetime_reversed INTEGER NOT NULL DEFAULT 0,
  tier TEXT NOT NULL DEFAULT 'Bronze',
  updated_at_ms BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pg_loyalty_tenant_balance
  ON public.loyalty_accounts (restaurant_id, points_balance DESC);

CREATE TABLE IF NOT EXISTS public.loyalty_transactions (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL,
  customer_id TEXT NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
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
  ON public.loyalty_transactions (restaurant_id, idempotency_key);

CREATE TABLE IF NOT EXISTS public.coupons (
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
  ON public.coupons (restaurant_id, code);

CREATE TABLE IF NOT EXISTS public.coupon_redemptions (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL,
  coupon_id TEXT NOT NULL REFERENCES public.coupons(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL,
  discount_applied DOUBLE PRECISION NOT NULL,
  status TEXT NOT NULL DEFAULT 'applied',
  redeemed_at_ms BIGINT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pg_coupon_redemption_order
  ON public.coupon_redemptions (restaurant_id, coupon_id, order_id);

-- ---------- WhatsApp Business Cloud API, Campaigns & Suppression ----------

CREATE TABLE IF NOT EXISTS public.whatsapp_settings (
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

CREATE TABLE IF NOT EXISTS public.whatsapp_templates (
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
  ON public.whatsapp_templates (restaurant_id, template_name, language);

CREATE TABLE IF NOT EXISTS public.whatsapp_campaigns (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  campaign_type TEXT NOT NULL,
  template_id TEXT REFERENCES public.whatsapp_templates(id) ON DELETE SET NULL,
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
  ON public.whatsapp_campaigns (restaurant_id, status, scheduled_for_ms);

CREATE TABLE IF NOT EXISTS public.whatsapp_campaign_recipients (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL,
  campaign_id TEXT NOT NULL REFERENCES public.whatsapp_campaigns(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  whatsapp_e164 TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  provider_message_id TEXT,
  error_code TEXT,
  error_message TEXT,
  sent_at_ms BIGINT,
  delivered_at_ms BIGINT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pg_wa_campaign_recipient
  ON public.whatsapp_campaign_recipients (campaign_id, customer_id);

CREATE TABLE IF NOT EXISTS public.whatsapp_message_logs (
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
  ON public.whatsapp_message_logs (restaurant_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_pg_wa_msg_provider
  ON public.whatsapp_message_logs (provider_message_id);

CREATE TABLE IF NOT EXISTS public.whatsapp_automation_rules (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL,
  rule_key TEXT NOT NULL,
  title TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  template_id TEXT REFERENCES public.whatsapp_templates(id) ON DELETE SET NULL,
  cooldown_hours INTEGER NOT NULL DEFAULT 24,
  max_per_customer_per_30d INTEGER NOT NULL DEFAULT 4,
  config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_run_at_ms BIGINT,
  updated_at_ms BIGINT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pg_wa_auto_rule
  ON public.whatsapp_automation_rules (restaurant_id, rule_key);

CREATE TABLE IF NOT EXISTS public.whatsapp_suppression_list (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL,
  whatsapp_e164 TEXT NOT NULL,
  reason TEXT NOT NULL,
  source TEXT NOT NULL,
  created_at_ms BIGINT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pg_wa_suppression
  ON public.whatsapp_suppression_list (restaurant_id, whatsapp_e164);

CREATE TABLE IF NOT EXISTS public.customer_self_service_tokens (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL,
  customer_id TEXT NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  expires_at_ms BIGINT NOT NULL,
  revoked_at_ms BIGINT,
  created_at_ms BIGINT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pg_css_token_hash
  ON public.customer_self_service_tokens (token_hash);

-- ---------- Supabase Row Level Security (Lock Down Public API) ----------
-- Your Node.js backend connects server-side via DATABASE_URL (privileged role).
-- Enabling RLS with no anon/authenticated policies prevents accidental exposure
-- through Supabase's public REST API.

ALTER TABLE public.kv_collections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rbac_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_order_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coupons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coupon_redemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_campaign_recipients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_message_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_automation_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_suppression_list ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_self_service_tokens ENABLE ROW LEVEL SECURITY;
