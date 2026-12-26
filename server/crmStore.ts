import crypto from 'node:crypto';
import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { getPostgresDb, isPostgresConfigured } from '../src/db/index.ts';
import {
  couponRedemptions,
  coupons,
  customerConsents,
  customerOrderHistory,
  customers,
  customerSelfServiceTokens,
  loyaltyAccounts,
  loyaltySettings,
  loyaltyTransactions,
  whatsappAutomationRules,
  whatsappCampaignRecipients,
  whatsappCampaigns,
  whatsappMessageLogs,
  whatsappSettings,
  whatsappSuppressionList,
  whatsappTemplates,
} from '../src/db/schema.ts';
import { getLocalDbHandle } from './localDb.ts';
import { ensurePostgresSchema } from './postgresStore.ts';

export const CONSENT_VERSION = 'v1.0';

// Ephemeral fallback key only when env var is absent (never hardcoded secret)
const ephemeralEncKey = crypto.randomBytes(32);
let warnedEphemeralKey = false;

function getEncryptionKey(): Buffer {
  const raw = (process.env.WHATSAPP_ENCRYPTION_KEY || process.env.BACKUP_ENCRYPTION_KEY || '').trim();
  if (raw) {
    return crypto.createHash('sha256').update(raw).digest();
  }
  if (!warnedEphemeralKey) {
    warnedEphemeralKey = true;
    console.warn(
      '[whatsapp] WHATSAPP_ENCRYPTION_KEY is not set; using an in-memory key for this process. Set WHATSAPP_ENCRYPTION_KEY in Secrets so saved Meta credentials persist across restarts.',
    );
  }
  return ephemeralEncKey;
}

export function encryptSecret(plaintext: string): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSecret(ciphertext: string | null | undefined): string | null {
  if (!ciphertext) return null;
  try {
    const parts = ciphertext.split(':');
    if (parts.length !== 4 || parts[0] !== 'v1') return null;
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const data = Buffer.from(parts[3], 'base64');
    const key = getEncryptionKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

export function normalizeE164(phoneRaw: string | undefined, countryCode = '+91'): string {
  if (!phoneRaw) return '';
  const trimmed = phoneRaw.trim();
  if (!trimmed) return '';
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return '';
  if (trimmed.startsWith('+')) {
    return `+${digits}`;
  }
  const ccDigits = countryCode.replace(/\D/g, '') || '91';
  // If user already typed full international digits starting with country code
  if (digits.length >= 11 && digits.startsWith(ccDigits)) {
    return `+${digits}`;
  }
  const localDigits = digits.replace(/^0+/, '');
  return `+${ccDigits}${localDigits}`;
}

export function makeCustomerId(restaurantId: string, mobileE164: string): string {
  return `cust-${crypto.createHash('sha256').update(`${restaurantId}:${mobileE164}`).digest('hex').slice(0, 16)}`;
}

export interface CrmCustomer {
  id: string;
  restaurantId: string;
  customerName: string;
  countryCode: string;
  mobileRaw: string;
  mobileE164: string;
  whatsappRaw: string | null;
  whatsappE164: string | null;
  email: string | null;
  birthdayMmdd: string | null;
  firstOrderAtMs: number | null;
  lastOrderAtMs: number | null;
  totalOrders: number;
  totalSpending: number;
  avgOrderValue: number;
  transactionalConsent: boolean;
  marketingConsent: boolean;
  consentVersion: string | null;
  consentSource: string | null;
  consentUpdatedAtMs: number | null;
  status: string;
  favoriteItems: { name: string; count: number }[];
  notes: string | null;
  loyaltyPoints: number;
  tier: string;
  segment: 'VIP' | 'High-Spending' | 'Regular' | 'Inactive' | 'At-Risk' | 'New';
  suppressed: boolean;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface LoyaltyConfig {
  restaurantId: string;
  enabled: boolean;
  spendUnitAmount: number;
  pointsPerUnit: number;
  redeemPointsUnit: number;
  redeemDiscountAmount: number;
  minRedeemPoints: number;
  welcomeBonusPoints: number;
  milestoneOrderCount: number;
  milestoneBonusPoints: number;
  pointsExpiryDays: number;
  updatedAtMs: number;
  updatedBy: string | null;
}

export interface CouponRecord {
  id: string;
  restaurantId: string;
  code: string;
  title: string;
  discountType: 'percent' | 'flat';
  discountValue: number;
  minOrderAmount: number;
  maxDiscountAmount: number | null;
  usageLimitTotal: number | null;
  usageLimitPerCustomer: number;
  usedCount: number;
  validFromMs: number | null;
  validUntilMs: number | null;
  targetSegment: string | null;
  active: boolean;
  createdAtMs: number;
}

export interface WhatsappConfigPublic {
  restaurantId: string;
  enabled: boolean;
  phoneNumberId: string;
  wabaId: string;
  graphApiVersion: string;
  hasAccessToken: boolean;
  hasAppSecret: boolean;
  hasWebhookVerifyToken: boolean;
  lastHealthStatus: string | null;
  lastHealthCheckedAtMs: number | null;
  updatedAtMs: number;
  encryptionKeyPersistent: boolean;
}

export interface WhatsappConfigSecret {
  restaurantId: string;
  enabled: boolean;
  phoneNumberId: string;
  wabaId: string;
  graphApiVersion: string;
  accessToken: string | null;
  appSecret: string | null;
  webhookVerifyToken: string | null;
}

export interface WhatsappTemplateRecord {
  id: string;
  restaurantId: string;
  templateName: string;
  language: string;
  category: 'UTILITY' | 'MARKETING' | 'AUTHENTICATION';
  eventKey: string | null;
  bodyPreview: string;
  variables: string[];
  approvalStatus: 'approved' | 'pending' | 'rejected';
  active: boolean;
  updatedAtMs: number;
}

export interface WhatsappCampaignRecord {
  id: string;
  restaurantId: string;
  name: string;
  campaignType: string;
  templateId: string | null;
  segmentFilter: {
    segments?: string[];
    minSpend?: number;
    minOrders?: number;
    inactiveDays?: number;
  };
  scheduledForMs: number | null;
  status: string;
  estimatedAudience: number;
  sentCount: number;
  deliveredCount: number;
  readCount: number;
  failedCount: number;
  convertedOrders: number;
  attributedRevenue: number;
  createdBy: string | null;
  approvedBy: string | null;
  createdAtMs: number;
  launchedAtMs: number | null;
}

export interface WhatsappAutomationRuleRecord {
  id: string;
  restaurantId: string;
  ruleKey: string;
  title: string;
  enabled: boolean;
  templateId: string | null;
  cooldownHours: number;
  maxPerCustomerPer30d: number;
  config: Record<string, unknown>;
  lastRunAtMs: number | null;
  updatedAtMs: number;
}

export interface WhatsappMessageLogRecord {
  id: string;
  restaurantId: string;
  customerId: string | null;
  orderId: string | null;
  campaignId: string | null;
  direction: string;
  messageCategory: string;
  eventKey: string | null;
  templateName: string | null;
  toE164: string;
  providerMessageId: string | null;
  status: string;
  attemptCount: number;
  idempotencyKey: string;
  errorSummary: string | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface ConsentEventRecord {
  id: string;
  restaurantId: string;
  customerId: string;
  consentType: 'transactional' | 'marketing';
  status: 'granted' | 'withdrawn';
  consentVersion: string;
  consentSource: string;
  consentTextSnapshot: string | null;
  phoneE164: string;
  createdAtMs: number;
}

export interface SuppressionEntry {
  id: string;
  restaurantId: string;
  whatsappE164: string;
  reason: string;
  source: string;
  createdAtMs: number;
}

export interface CrmOrderSyncInput {
  id: string;
  restaurantId: string;
  branchId?: string;
  orderNumber: string;
  customerName: string;
  customerPhone?: string;
  customerCountryCode?: string;
  customerWhatsapp?: string;
  customerEmail?: string;
  whatsappUpdatesConsent?: boolean;
  whatsappConsentAt?: string;
  whatsappMarketingConsent?: boolean;
  whatsappMarketingConsentAt?: string;
  whatsappConsentVersion?: string;
  status: string;
  paymentStatus: string;
  subtotal: number;
  taxAmount: number;
  discountAmount?: number;
  couponCode?: string;
  loyaltyPointsRedeemed?: number;
  loyaltyDiscountAmount?: number;
  totalAmount: number;
  source: string;
  items: { productId: string; name: string; quantity: number; unitPrice: number }[];
  createdAtMs: number;
}

let sqliteSchemaReady = false;
let pgSchemaReadyPromise: Promise<boolean> | null = null;
let pgRetryAfterMs = 0;

function ensureSqliteCrmSchema() {
  const db = getLocalDbHandle();
  if (sqliteSchemaReady) return db;
  db.exec(`
    CREATE TABLE IF NOT EXISTS crm_customers (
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
      first_order_at_ms INTEGER,
      last_order_at_ms INTEGER,
      total_orders INTEGER NOT NULL DEFAULT 0,
      total_spending REAL NOT NULL DEFAULT 0,
      avg_order_value REAL NOT NULL DEFAULT 0,
      transactional_consent INTEGER NOT NULL DEFAULT 0,
      marketing_consent INTEGER NOT NULL DEFAULT 0,
      consent_version TEXT,
      consent_source TEXT,
      consent_updated_at_ms INTEGER,
      status TEXT NOT NULL DEFAULT 'active',
      favorite_items_json TEXT NOT NULL DEFAULT '[]',
      notes TEXT,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_customers_tenant_mobile
      ON crm_customers (restaurant_id, mobile_e164);
    CREATE INDEX IF NOT EXISTS idx_crm_customers_tenant_whatsapp
      ON crm_customers (restaurant_id, whatsapp_e164);

    CREATE TABLE IF NOT EXISTS crm_customer_consents (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      consent_type TEXT NOT NULL,
      status TEXT NOT NULL,
      consent_version TEXT NOT NULL,
      consent_source TEXT NOT NULL,
      consent_text_snapshot TEXT,
      phone_e164 TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_crm_consents_customer
      ON crm_customer_consents (restaurant_id, customer_id, created_at_ms DESC);

    CREATE TABLE IF NOT EXISTS crm_customer_order_history (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      order_id TEXT NOT NULL,
      order_number TEXT NOT NULL,
      branch_id TEXT,
      order_status TEXT NOT NULL,
      payment_status TEXT NOT NULL,
      subtotal REAL NOT NULL,
      discount_amount REAL NOT NULL DEFAULT 0,
      tax_amount REAL NOT NULL,
      total_amount REAL NOT NULL,
      items_json TEXT NOT NULL,
      campaign_id TEXT,
      attribution_type TEXT NOT NULL DEFAULT 'organic',
      ordered_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_coh_tenant_order
      ON crm_customer_order_history (restaurant_id, order_id);

    CREATE TABLE IF NOT EXISTS crm_loyalty_settings (
      restaurant_id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 1,
      spend_unit_amount REAL NOT NULL DEFAULT 100,
      points_per_unit INTEGER NOT NULL DEFAULT 5,
      redeem_points_unit INTEGER NOT NULL DEFAULT 100,
      redeem_discount_amount REAL NOT NULL DEFAULT 20,
      min_redeem_points INTEGER NOT NULL DEFAULT 100,
      welcome_bonus_points INTEGER NOT NULL DEFAULT 25,
      milestone_order_count INTEGER NOT NULL DEFAULT 5,
      milestone_bonus_points INTEGER NOT NULL DEFAULT 50,
      points_expiry_days INTEGER NOT NULL DEFAULT 365,
      updated_at_ms INTEGER NOT NULL,
      updated_by TEXT
    );

    CREATE TABLE IF NOT EXISTS crm_loyalty_accounts (
      customer_id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL,
      points_balance INTEGER NOT NULL DEFAULT 0 CHECK (points_balance >= 0),
      lifetime_earned INTEGER NOT NULL DEFAULT 0,
      lifetime_redeemed INTEGER NOT NULL DEFAULT 0,
      lifetime_reversed INTEGER NOT NULL DEFAULT 0,
      tier TEXT NOT NULL DEFAULT 'Bronze',
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS crm_loyalty_transactions (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      order_id TEXT,
      tx_type TEXT NOT NULL,
      points_delta INTEGER NOT NULL,
      balance_after INTEGER NOT NULL,
      idempotency_key TEXT NOT NULL,
      expires_at_ms INTEGER,
      summary TEXT NOT NULL,
      actor_id TEXT,
      created_at_ms INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_loyalty_tx_idem
      ON crm_loyalty_transactions (restaurant_id, idempotency_key);

    CREATE TABLE IF NOT EXISTS crm_coupons (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL,
      code TEXT NOT NULL,
      title TEXT NOT NULL,
      discount_type TEXT NOT NULL,
      discount_value REAL NOT NULL,
      min_order_amount REAL NOT NULL DEFAULT 0,
      max_discount_amount REAL,
      usage_limit_total INTEGER,
      usage_limit_per_customer INTEGER NOT NULL DEFAULT 1,
      used_count INTEGER NOT NULL DEFAULT 0,
      valid_from_ms INTEGER,
      valid_until_ms INTEGER,
      target_segment TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      created_at_ms INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_coupons_tenant_code
      ON crm_coupons (restaurant_id, code);

    CREATE TABLE IF NOT EXISTS crm_coupon_redemptions (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL,
      coupon_id TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      order_id TEXT NOT NULL,
      discount_applied REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'applied',
      redeemed_at_ms INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_coupon_redemption_order
      ON crm_coupon_redemptions (restaurant_id, coupon_id, order_id);

    CREATE TABLE IF NOT EXISTS crm_whatsapp_settings (
      restaurant_id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 0,
      phone_number_id TEXT,
      waba_id TEXT,
      graph_api_version TEXT NOT NULL DEFAULT 'v22.0',
      encrypted_access_token TEXT,
      encrypted_app_secret TEXT,
      encrypted_webhook_verify_token TEXT,
      last_health_status TEXT,
      last_health_checked_at_ms INTEGER,
      updated_at_ms INTEGER NOT NULL,
      updated_by TEXT
    );

    CREATE TABLE IF NOT EXISTS crm_whatsapp_templates (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL,
      template_name TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'en',
      category TEXT NOT NULL,
      event_key TEXT,
      body_preview TEXT NOT NULL,
      variables_json TEXT NOT NULL DEFAULT '[]',
      approval_status TEXT NOT NULL DEFAULT 'pending',
      active INTEGER NOT NULL DEFAULT 1,
      updated_at_ms INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_wa_templates_key
      ON crm_whatsapp_templates (restaurant_id, template_name, language);

    CREATE TABLE IF NOT EXISTS crm_whatsapp_campaigns (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL,
      name TEXT NOT NULL,
      campaign_type TEXT NOT NULL,
      template_id TEXT,
      segment_filter_json TEXT NOT NULL DEFAULT '{}',
      scheduled_for_ms INTEGER,
      status TEXT NOT NULL DEFAULT 'draft',
      estimated_audience INTEGER NOT NULL DEFAULT 0,
      sent_count INTEGER NOT NULL DEFAULT 0,
      delivered_count INTEGER NOT NULL DEFAULT 0,
      read_count INTEGER NOT NULL DEFAULT 0,
      failed_count INTEGER NOT NULL DEFAULT 0,
      converted_orders INTEGER NOT NULL DEFAULT 0,
      attributed_revenue REAL NOT NULL DEFAULT 0,
      created_by TEXT,
      approved_by TEXT,
      created_at_ms INTEGER NOT NULL,
      launched_at_ms INTEGER
    );

    CREATE TABLE IF NOT EXISTS crm_whatsapp_campaign_recipients (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL,
      campaign_id TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      whatsapp_e164 TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      provider_message_id TEXT,
      error_code TEXT,
      error_message TEXT,
      sent_at_ms INTEGER,
      delivered_at_ms INTEGER
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_wa_campaign_recipient
      ON crm_whatsapp_campaign_recipients (campaign_id, customer_id);

    CREATE TABLE IF NOT EXISTS crm_whatsapp_message_logs (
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
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_wa_msg_idem
      ON crm_whatsapp_message_logs (restaurant_id, idempotency_key);
    CREATE INDEX IF NOT EXISTS idx_crm_wa_msg_provider
      ON crm_whatsapp_message_logs (provider_message_id);

    CREATE TABLE IF NOT EXISTS crm_whatsapp_automation_rules (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL,
      rule_key TEXT NOT NULL,
      title TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0,
      template_id TEXT,
      cooldown_hours INTEGER NOT NULL DEFAULT 24,
      max_per_customer_per_30d INTEGER NOT NULL DEFAULT 4,
      config_json TEXT NOT NULL DEFAULT '{}',
      last_run_at_ms INTEGER,
      updated_at_ms INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_wa_auto_rule
      ON crm_whatsapp_automation_rules (restaurant_id, rule_key);

    CREATE TABLE IF NOT EXISTS crm_whatsapp_suppression_list (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL,
      whatsapp_e164 TEXT NOT NULL,
      reason TEXT NOT NULL,
      source TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_wa_suppression
      ON crm_whatsapp_suppression_list (restaurant_id, whatsapp_e164);

    CREATE TABLE IF NOT EXISTS crm_customer_self_service_tokens (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      token_hash TEXT NOT NULL,
      expires_at_ms INTEGER NOT NULL,
      revoked_at_ms INTEGER,
      created_at_ms INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_css_token_hash
      ON crm_customer_self_service_tokens (token_hash);
  `);
  sqliteSchemaReady = true;
  return db;
}

async function ensurePgReady() {
  if (!isPostgresConfigured()) return null;
  if (Date.now() < pgRetryAfterMs) return null;
  if (!pgSchemaReadyPromise) {
    pgSchemaReadyPromise = ensurePostgresSchema()
      .then(() => {
        pgRetryAfterMs = 0;
        return true;
      })
      .catch((err) => {
        pgSchemaReadyPromise = null;
        const msg = err instanceof Error ? err.message : String(err);
        const causeMsg = err instanceof Error && err.cause instanceof Error ? err.cause.message : '';
        const isDnsError = /ENOTFOUND|EAI_AGAIN|ECONNREFUSED/i.test(`${msg} ${causeMsg}`);
        pgRetryAfterMs = Date.now() + (isDnsError ? 5 * 60_000 : 30_000);
        console.warn('[crmStore] PostgreSQL unavailable, using SQLite fallback:', causeMsg || msg);
        return false;
      });
  }
  const ok = await pgSchemaReadyPromise;
  return ok ? getPostgresDb() : null;
}

function computeTier(lifetimeEarned: number): string {
  if (lifetimeEarned >= 1000) return 'Platinum';
  if (lifetimeEarned >= 400) return 'Gold';
  if (lifetimeEarned >= 150) return 'Silver';
  return 'Bronze';
}

function computeSegment(totalOrders: number, totalSpending: number, lastOrderAtMs: number | null): CrmCustomer['segment'] {
  const daysSince = lastOrderAtMs ? (Date.now() - lastOrderAtMs) / 86_400_000 : 999;
  if (totalOrders >= 10 || totalSpending >= 5000) return 'VIP';
  if (totalSpending >= 2500) return 'High-Spending';
  if (daysSince >= 30 && totalOrders > 0) return 'Inactive';
  if (daysSince >= 14 && totalOrders > 0) return 'At-Risk';
  if (totalOrders >= 2) return 'Regular';
  return 'New';
}

function mergeFavoriteItems(
  existing: { name: string; count: number }[],
  newItems: { name: string; quantity: number }[],
): { name: string; count: number }[] {
  const map = new Map<string, number>();
  for (const item of existing) map.set(item.name, item.count);
  for (const item of newItems) {
    map.set(item.name, (map.get(item.name) || 0) + Math.max(1, item.quantity));
  }
  return Array.from(map.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 12);
}

const DEFAULT_TEMPLATES = [
  {
    key: 'order_confirmed',
    templateName: 'order_confirmed',
    category: 'UTILITY' as const,
    eventKey: 'order_confirmed',
    bodyPreview: 'Hi {{1}}, your order {{2}} at {{3}} is confirmed! Total: {{4}}. We will update you when the chef accepts.',
    variables: ['customer_name', 'order_number', 'restaurant_name', 'total_amount'],
  },
  {
    key: 'order_accepted',
    templateName: 'order_accepted',
    category: 'UTILITY' as const,
    eventKey: 'order_accepted',
    bodyPreview: 'Good news {{1}}! Chef accepted order {{2}}. Estimated preparation time: {{3}} minutes.',
    variables: ['customer_name', 'order_number', 'eta_minutes'],
  },
  {
    key: 'food_preparing',
    templateName: 'food_preparing',
    category: 'UTILITY' as const,
    eventKey: 'food_preparing',
    bodyPreview: 'Hi {{1}}, our kitchen has started preparing your order {{2}}.',
    variables: ['customer_name', 'order_number'],
  },
  {
    key: 'food_ready',
    templateName: 'food_ready',
    category: 'UTILITY' as const,
    eventKey: 'food_ready',
    bodyPreview: 'Hi {{1}}, your order {{2}} is READY! {{3}} is bringing it right over.',
    variables: ['customer_name', 'order_number', 'waiter_name'],
  },
  {
    key: 'order_completed',
    templateName: 'order_completed',
    category: 'UTILITY' as const,
    eventKey: 'order_completed',
    bodyPreview: 'Thank you for dining with {{1}}, {{2}}! Order {{3}} total: {{4}}. Points earned: {{5}}.',
    variables: ['restaurant_name', 'customer_name', 'order_number', 'total_amount', 'points_earned'],
  },
  {
    key: 'welcome_offer',
    templateName: 'welcome_offer',
    category: 'MARKETING' as const,
    eventKey: 'first_order_welcome',
    bodyPreview: 'Welcome to {{1}}, {{2}}! Enjoy {{3}} bonus loyalty points on your next visit. Reply STOP to opt out.',
    variables: ['restaurant_name', 'customer_name', 'bonus_points'],
  },
  {
    key: 'milestone_reward',
    templateName: 'milestone_reward',
    category: 'MARKETING' as const,
    eventKey: 'fifth_order_reward',
    bodyPreview: 'Congrats {{1}}! You hit your {{2}} order milestone at {{3}} and unlocked {{4}} bonus points. Reply STOP to opt out.',
    variables: ['customer_name', 'order_count', 'restaurant_name', 'bonus_points'],
  },
  {
    key: 'winback_30d',
    templateName: 'winback_30d',
    category: 'MARKETING' as const,
    eventKey: 'inactive_30d',
    bodyPreview: 'We miss you at {{1}}, {{2}}! Come back this week and use code {{3}} for a special reward. Reply STOP to opt out.',
    variables: ['restaurant_name', 'customer_name', 'coupon_code'],
  },
];

const DEFAULT_AUTOMATION_RULES = [
  { ruleKey: 'first_order_welcome', title: 'First order welcome bonus message', templateKey: 'welcome_offer', cooldownHours: 720, maxPer30d: 1 },
  { ruleKey: 'fifth_order_reward', title: '5th order milestone reward alert', templateKey: 'milestone_reward', cooldownHours: 720, maxPer30d: 1 },
  { ruleKey: 'inactive_7d', title: 'Inactive 7 days return offer', templateKey: 'winback_30d', cooldownHours: 168, maxPer30d: 2 },
  { ruleKey: 'inactive_30d', title: 'Inactive 30 days win-back campaign', templateKey: 'winback_30d', cooldownHours: 720, maxPer30d: 1 },
  { ruleKey: 'points_earned', title: 'Loyalty points earned notification', templateKey: 'order_completed', cooldownHours: 1, maxPer30d: 15 },
];

export function defaultLoyaltySettings(restaurantId: string): LoyaltyConfig {
  return {
    restaurantId,
    enabled: true,
    spendUnitAmount: 100,
    pointsPerUnit: 5,
    redeemPointsUnit: 100,
    redeemDiscountAmount: 20,
    minRedeemPoints: 100,
    welcomeBonusPoints: 25,
    milestoneOrderCount: 5,
    milestoneBonusPoints: 50,
    pointsExpiryDays: 365,
    updatedAtMs: Date.now(),
    updatedBy: null,
  };
}

export async function ensureTenantCrmDefaults(restaurantId: string): Promise<void> {
  const now = Date.now();
  const pgDb = await ensurePgReady();
  if (pgDb) {
    await pgDb.insert(loyaltySettings).values({
      restaurantId,
      enabled: true,
      spendUnitAmount: 100,
      pointsPerUnit: 5,
      redeemPointsUnit: 100,
      redeemDiscountAmount: 20,
      minRedeemPoints: 100,
      welcomeBonusPoints: 25,
      milestoneOrderCount: 5,
      milestoneBonusPoints: 50,
      pointsExpiryDays: 365,
      updatedAtMs: now,
    }).onConflictDoNothing();

    for (const t of DEFAULT_TEMPLATES) {
      const id = `tpl-${restaurantId}-${t.key}`;
      await pgDb.insert(whatsappTemplates).values({
        id,
        restaurantId,
        templateName: t.templateName,
        language: 'en',
        category: t.category,
        eventKey: t.eventKey,
        bodyPreview: t.bodyPreview,
        variablesJson: t.variables,
        approvalStatus: 'pending',
        active: true,
        updatedAtMs: now,
      }).onConflictDoNothing();
    }
    for (const r of DEFAULT_AUTOMATION_RULES) {
      const id = `auto-${restaurantId}-${r.ruleKey}`;
      await pgDb.insert(whatsappAutomationRules).values({
        id,
        restaurantId,
        ruleKey: r.ruleKey,
        title: r.title,
        enabled: false,
        templateId: `tpl-${restaurantId}-${r.templateKey}`,
        cooldownHours: r.cooldownHours,
        maxPerCustomerPer30d: r.maxPer30d,
        configJson: {},
        updatedAtMs: now,
      }).onConflictDoNothing();
    }
    return;
  }

  const db = ensureSqliteCrmSchema();
  db.prepare(`
    INSERT OR IGNORE INTO crm_loyalty_settings (
      restaurant_id, enabled, spend_unit_amount, points_per_unit, redeem_points_unit,
      redeem_discount_amount, min_redeem_points, welcome_bonus_points,
      milestone_order_count, milestone_bonus_points, points_expiry_days, updated_at_ms
    ) VALUES (?, 1, 100, 5, 100, 20, 100, 25, 5, 50, 365, ?)
  `).run(restaurantId, now);

  const insertTpl = db.prepare(`
    INSERT OR IGNORE INTO crm_whatsapp_templates (
      id, restaurant_id, template_name, language, category, event_key, body_preview,
      variables_json, approval_status, active, updated_at_ms
    ) VALUES (?, ?, ?, 'en', ?, ?, ?, ?, 'pending', 1, ?)
  `);
  for (const t of DEFAULT_TEMPLATES) {
    insertTpl.run(
      `tpl-${restaurantId}-${t.key}`,
      restaurantId,
      t.templateName,
      t.category,
      t.eventKey,
      t.bodyPreview,
      JSON.stringify(t.variables),
      now,
    );
  }

  const insertRule = db.prepare(`
    INSERT OR IGNORE INTO crm_whatsapp_automation_rules (
      id, restaurant_id, rule_key, title, enabled, template_id, cooldown_hours,
      max_per_customer_per_30d, config_json, updated_at_ms
    ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, '{}', ?)
  `);
  for (const r of DEFAULT_AUTOMATION_RULES) {
    insertRule.run(
      `auto-${restaurantId}-${r.ruleKey}`,
      restaurantId,
      r.ruleKey,
      r.title,
      `tpl-${restaurantId}-${r.templateKey}`,
      r.cooldownHours,
      r.maxPer30d,
      now,
    );
  }

  // Seed default demo coupons if none exist for tenant
  const couponCount = (db.prepare('SELECT COUNT(*) AS cnt FROM crm_coupons WHERE restaurant_id = ?').get(restaurantId) as { cnt: number }).cnt;
  if (couponCount === 0) {
    const insertCoupon = db.prepare(`
      INSERT OR IGNORE INTO crm_coupons (
        id, restaurant_id, code, title, discount_type, discount_value, min_order_amount,
        max_discount_amount, usage_limit_total, usage_limit_per_customer, used_count,
        valid_from_ms, valid_until_ms, target_segment, active, created_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, 0, NULL, NULL, NULL, 1, ?)
    `);
    insertCoupon.run(`cpn-${restaurantId}-fyntric10`, restaurantId, 'FYNTRIC10', '10% off your order', 'percent', 10, 0, 250, now);
    insertCoupon.run(`cpn-${restaurantId}-welcome50`, restaurantId, 'WELCOME50', '50 flat off welcome reward', 'flat', 50, 150, 50, now);
    insertCoupon.run(`cpn-${restaurantId}-feast15`, restaurantId, 'FEAST15', '15% off feast orders (500+)', 'percent', 15, 500, 400, now);
  }
}

export async function getLoyaltySettings(restaurantId: string): Promise<LoyaltyConfig> {
  await ensureTenantCrmDefaults(restaurantId);
  const pgDb = await ensurePgReady();
  if (pgDb) {
    const rows = await pgDb.select().from(loyaltySettings).where(eq(loyaltySettings.restaurantId, restaurantId)).limit(1);
    if (rows[0]) return rows[0];
    return defaultLoyaltySettings(restaurantId);
  }
  const db = ensureSqliteCrmSchema();
  const row = db.prepare('SELECT * FROM crm_loyalty_settings WHERE restaurant_id = ?').get(restaurantId) as Record<string, unknown> | undefined;
  if (!row) return defaultLoyaltySettings(restaurantId);
  return {
    restaurantId: String(row.restaurant_id),
    enabled: Boolean(row.enabled),
    spendUnitAmount: Number(row.spend_unit_amount),
    pointsPerUnit: Number(row.points_per_unit),
    redeemPointsUnit: Number(row.redeem_points_unit),
    redeemDiscountAmount: Number(row.redeem_discount_amount),
    minRedeemPoints: Number(row.min_redeem_points),
    welcomeBonusPoints: Number(row.welcome_bonus_points),
    milestoneOrderCount: Number(row.milestone_order_count),
    milestoneBonusPoints: Number(row.milestone_bonus_points),
    pointsExpiryDays: Number(row.points_expiry_days),
    updatedAtMs: Number(row.updated_at_ms),
    updatedBy: row.updated_by ? String(row.updated_by) : null,
  };
}

export async function saveLoyaltySettings(
  restaurantId: string,
  input: Omit<LoyaltyConfig, 'restaurantId' | 'updatedAtMs' | 'updatedBy'>,
  actorId: string,
): Promise<LoyaltyConfig> {
  const now = Date.now();
  const next: LoyaltyConfig = { ...input, restaurantId, updatedAtMs: now, updatedBy: actorId };
  const pgDb = await ensurePgReady();
  if (pgDb) {
    await pgDb.insert(loyaltySettings).values(next).onConflictDoUpdate({
      target: loyaltySettings.restaurantId,
      set: { ...input, updatedAtMs: now, updatedBy: actorId },
    });
    return next;
  }
  const db = ensureSqliteCrmSchema();
  db.prepare(`
    INSERT INTO crm_loyalty_settings (
      restaurant_id, enabled, spend_unit_amount, points_per_unit, redeem_points_unit,
      redeem_discount_amount, min_redeem_points, welcome_bonus_points,
      milestone_order_count, milestone_bonus_points, points_expiry_days, updated_at_ms, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(restaurant_id) DO UPDATE SET
      enabled = excluded.enabled,
      spend_unit_amount = excluded.spend_unit_amount,
      points_per_unit = excluded.points_per_unit,
      redeem_points_unit = excluded.redeem_points_unit,
      redeem_discount_amount = excluded.redeem_discount_amount,
      min_redeem_points = excluded.min_redeem_points,
      welcome_bonus_points = excluded.welcome_bonus_points,
      milestone_order_count = excluded.milestone_order_count,
      milestone_bonus_points = excluded.milestone_bonus_points,
      points_expiry_days = excluded.points_expiry_days,
      updated_at_ms = excluded.updated_at_ms,
      updated_by = excluded.updated_by
  `).run(
    restaurantId,
    input.enabled ? 1 : 0,
    input.spendUnitAmount,
    input.pointsPerUnit,
    input.redeemPointsUnit,
    input.redeemDiscountAmount,
    input.minRedeemPoints,
    input.welcomeBonusPoints,
    input.milestoneOrderCount,
    input.milestoneBonusPoints,
    input.pointsExpiryDays,
    now,
    actorId,
  );
  return next;
}

export async function adjustLoyaltyPoints(params: {
  restaurantId: string;
  customerId: string;
  pointsDelta: number;
  txType: 'earn' | 'welcome_bonus' | 'milestone_bonus' | 'redeem' | 'reverse' | 'manual_adjust';
  idempotencyKey: string;
  summary: string;
  orderId?: string | null;
  actorId?: string | null;
  expiresAtMs?: number | null;
}): Promise<{ applied: boolean; balanceAfter: number }> {
  const now = Date.now();
  const pgDb = await ensurePgReady();
  if (pgDb) {
    return pgDb.transaction(async (tx) => {
      const existingTx = await tx
        .select({ balanceAfter: loyaltyTransactions.balanceAfter })
        .from(loyaltyTransactions)
        .where(
          and(
            eq(loyaltyTransactions.restaurantId, params.restaurantId),
            eq(loyaltyTransactions.idempotencyKey, params.idempotencyKey),
          ),
        )
        .limit(1);
      if (existingTx.length > 0) {
        return { applied: false, balanceAfter: existingTx[0].balanceAfter };
      }

      await tx.insert(loyaltyAccounts).values({
        customerId: params.customerId,
        restaurantId: params.restaurantId,
        pointsBalance: 0,
        lifetimeEarned: 0,
        lifetimeRedeemed: 0,
        lifetimeReversed: 0,
        tier: 'Bronze',
        updatedAtMs: now,
      }).onConflictDoNothing();

      const acctRows = await tx
        .select()
        .from(loyaltyAccounts)
        .where(eq(loyaltyAccounts.customerId, params.customerId))
        .limit(1);
      const acct = acctRows[0];
      const nextBalance = Math.max(0, (acct?.pointsBalance || 0) + params.pointsDelta);
      const nextEarned = (acct?.lifetimeEarned || 0) + (params.pointsDelta > 0 ? params.pointsDelta : 0);
      const nextRedeemed = (acct?.lifetimeRedeemed || 0) + (params.txType === 'redeem' ? Math.abs(params.pointsDelta) : 0);
      const nextReversed = (acct?.lifetimeReversed || 0) + (params.txType === 'reverse' ? Math.abs(params.pointsDelta) : 0);

      await tx.update(loyaltyAccounts).set({
        pointsBalance: nextBalance,
        lifetimeEarned: nextEarned,
        lifetimeRedeemed: nextRedeemed,
        lifetimeReversed: nextReversed,
        tier: computeTier(nextEarned),
        updatedAtMs: now,
      }).where(eq(loyaltyAccounts.customerId, params.customerId));

      await tx.insert(loyaltyTransactions).values({
        id: `ltx-${crypto.randomBytes(6).toString('hex')}`,
        restaurantId: params.restaurantId,
        customerId: params.customerId,
        orderId: params.orderId ?? null,
        txType: params.txType,
        pointsDelta: params.pointsDelta,
        balanceAfter: nextBalance,
        idempotencyKey: params.idempotencyKey,
        expiresAtMs: params.expiresAtMs ?? null,
        summary: params.summary,
        actorId: params.actorId ?? null,
        createdAtMs: now,
      });

      return { applied: true, balanceAfter: nextBalance };
    });
  }

  const db = ensureSqliteCrmSchema();
  try {
    db.exec('BEGIN IMMEDIATE');
    const existing = db
      .prepare('SELECT balance_after FROM crm_loyalty_transactions WHERE restaurant_id = ? AND idempotency_key = ?')
      .get(params.restaurantId, params.idempotencyKey) as { balance_after: number } | undefined;
    if (existing) {
      db.exec('COMMIT');
      return { applied: false, balanceAfter: Number(existing.balance_after) };
    }

    db.prepare(`
      INSERT OR IGNORE INTO crm_loyalty_accounts (
        customer_id, restaurant_id, points_balance, lifetime_earned, lifetime_redeemed, lifetime_reversed, tier, updated_at_ms
      ) VALUES (?, ?, 0, 0, 0, 0, 'Bronze', ?)
    `).run(params.customerId, params.restaurantId, now);

    const acct = db
      .prepare('SELECT * FROM crm_loyalty_accounts WHERE customer_id = ?')
      .get(params.customerId) as {
        points_balance: number;
        lifetime_earned: number;
        lifetime_redeemed: number;
        lifetime_reversed: number;
      };
    const nextBalance = Math.max(0, Number(acct.points_balance) + params.pointsDelta);
    const nextEarned = Number(acct.lifetime_earned) + (params.pointsDelta > 0 ? params.pointsDelta : 0);
    const nextRedeemed = Number(acct.lifetime_redeemed) + (params.txType === 'redeem' ? Math.abs(params.pointsDelta) : 0);
    const nextReversed = Number(acct.lifetime_reversed) + (params.txType === 'reverse' ? Math.abs(params.pointsDelta) : 0);

    db.prepare(`
      UPDATE crm_loyalty_accounts
      SET points_balance = ?, lifetime_earned = ?, lifetime_redeemed = ?, lifetime_reversed = ?, tier = ?, updated_at_ms = ?
      WHERE customer_id = ?
    `).run(nextBalance, nextEarned, nextRedeemed, nextReversed, computeTier(nextEarned), now, params.customerId);

    db.prepare(`
      INSERT INTO crm_loyalty_transactions (
        id, restaurant_id, customer_id, order_id, tx_type, points_delta, balance_after,
        idempotency_key, expires_at_ms, summary, actor_id, created_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      `ltx-${crypto.randomBytes(6).toString('hex')}`,
      params.restaurantId,
      params.customerId,
      params.orderId ?? null,
      params.txType,
      params.pointsDelta,
      nextBalance,
      params.idempotencyKey,
      params.expiresAtMs ?? null,
      params.summary,
      params.actorId ?? null,
      now,
    );
    db.exec('COMMIT');
    return { applied: true, balanceAfter: nextBalance };
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    throw err;
  }
}

export async function recordOrderInCrm(order: CrmOrderSyncInput): Promise<{
  customerId: string | null;
  pointsEarned: number;
  isFirstOrder: boolean;
}> {
  if (!order.customerPhone) {
    return { customerId: null, pointsEarned: 0, isFirstOrder: false };
  }
  await ensureTenantCrmDefaults(order.restaurantId);
  const countryCode = order.customerCountryCode || '+91';
  const mobileE164 = normalizeE164(order.customerPhone, countryCode);
  if (mobileE164.length < 8) {
    return { customerId: null, pointsEarned: 0, isFirstOrder: false };
  }
  const whatsappRaw = (order.customerWhatsapp || order.customerPhone).trim();
  const whatsappE164 = normalizeE164(whatsappRaw, countryCode) || mobileE164;
  const emailClean = order.customerEmail?.trim().toLowerCase() || null;
  const consentVersion = order.whatsappConsentVersion || CONSENT_VERSION;
  const consentSource = order.source === 'qr' ? 'qr_checkout' : order.source;
  const now = Date.now();
  const customerId = makeCustomerId(order.restaurantId, mobileE164);
  const loyalty = await getLoyaltySettings(order.restaurantId);
  const isCancelledOrRefunded = order.status === 'cancelled' || order.paymentStatus === 'refunded';

  let isFirstOrder = false;
  let totalOrdersNow = 1;
  let pointsEarned = 0;
  let recordedNewOrder = false;

  const pgDb = await ensurePgReady();
  if (pgDb) {
    const existingCust = await pgDb.select().from(customers).where(
      and(eq(customers.restaurantId, order.restaurantId), eq(customers.mobileE164, mobileE164)),
    ).limit(1);
    const existingHist = await pgDb.select({ id: customerOrderHistory.id }).from(customerOrderHistory).where(
      and(eq(customerOrderHistory.restaurantId, order.restaurantId), eq(customerOrderHistory.orderId, order.id)),
    ).limit(1);
    const alreadyExists = existingHist.length > 0;

    if (existingCust.length === 0) {
      isFirstOrder = true;
      recordedNewOrder = true;
      const favs = mergeFavoriteItems([], order.items);
      await pgDb.insert(customers).values({
        id: customerId,
        restaurantId: order.restaurantId,
        customerName: order.customerName,
        countryCode,
        mobileRaw: order.customerPhone,
        mobileE164,
        whatsappRaw,
        whatsappE164,
        email: emailClean,
        firstOrderAtMs: order.createdAtMs,
        lastOrderAtMs: order.createdAtMs,
        totalOrders: 1,
        totalSpending: order.totalAmount,
        avgOrderValue: order.totalAmount,
        transactionalConsent: Boolean(order.whatsappUpdatesConsent),
        marketingConsent: Boolean(order.whatsappMarketingConsent),
        consentVersion,
        consentSource,
        consentUpdatedAtMs: order.whatsappUpdatesConsent || order.whatsappMarketingConsent ? now : null,
        status: 'active',
        favoriteItemsJson: favs,
        createdAtMs: now,
        updatedAtMs: now,
      }).onConflictDoNothing();
    } else if (!alreadyExists) {
      recordedNewOrder = true;
      const prev = existingCust[0];
      totalOrdersNow = prev.totalOrders + 1;
      const nextSpend = Math.round((prev.totalSpending + order.totalAmount) * 100) / 100;
      const favs = mergeFavoriteItems((prev.favoriteItemsJson as { name: string; count: number }[]) || [], order.items);
      await pgDb.update(customers).set({
        customerName: order.customerName || prev.customerName,
        countryCode,
        whatsappRaw: whatsappRaw || prev.whatsappRaw,
        whatsappE164: whatsappE164 || prev.whatsappE164,
        email: emailClean || prev.email,
        lastOrderAtMs: Math.max(prev.lastOrderAtMs ?? 0, order.createdAtMs),
        totalOrders: totalOrdersNow,
        totalSpending: nextSpend,
        avgOrderValue: Math.round((nextSpend / totalOrdersNow) * 100) / 100,
        transactionalConsent: Boolean(order.whatsappUpdatesConsent) || prev.transactionalConsent,
        // Never assume marketing consent from phone number — only update when explicitly granted
        marketingConsent: order.whatsappMarketingConsent ? true : prev.marketingConsent,
        consentVersion: order.whatsappUpdatesConsent || order.whatsappMarketingConsent ? consentVersion : prev.consentVersion,
        consentSource: order.whatsappUpdatesConsent || order.whatsappMarketingConsent ? consentSource : prev.consentSource,
        consentUpdatedAtMs: order.whatsappUpdatesConsent || order.whatsappMarketingConsent ? now : prev.consentUpdatedAtMs,
        favoriteItemsJson: favs,
        updatedAtMs: now,
      }).where(eq(customers.id, prev.id));
    }

    if (order.whatsappUpdatesConsent) {
      await pgDb.insert(customerConsents).values({
        id: `cns-${order.id}-tx`,
        restaurantId: order.restaurantId,
        customerId,
        consentType: 'transactional',
        status: 'granted',
        consentVersion,
        consentSource,
        consentTextSnapshot: 'I agree to receive order confirmations, preparation updates, and order-related notifications on WhatsApp.',
        phoneE164: whatsappE164,
        createdAtMs: now,
      }).onConflictDoNothing();
    }
    if (order.whatsappMarketingConsent) {
      await pgDb.insert(customerConsents).values({
        id: `cns-${order.id}-mkt`,
        restaurantId: order.restaurantId,
        customerId,
        consentType: 'marketing',
        status: 'granted',
        consentVersion,
        consentSource,
        consentTextSnapshot: 'I would like to receive restaurant offers, discounts, new menu announcements, and promotional messages on WhatsApp.',
        phoneE164: whatsappE164,
        createdAtMs: now,
      }).onConflictDoNothing();
    }

    await pgDb.insert(customerOrderHistory).values({
      id: `coh-${order.id}`,
      restaurantId: order.restaurantId,
      customerId,
      orderId: order.id,
      orderNumber: order.orderNumber,
      branchId: order.branchId ?? null,
      orderStatus: order.status,
      paymentStatus: order.paymentStatus,
      subtotal: order.subtotal,
      discountAmount: order.discountAmount ?? 0,
      taxAmount: order.taxAmount,
      totalAmount: order.totalAmount,
      itemsJson: order.items,
      attributionType: 'organic',
      orderedAtMs: order.createdAtMs,
      updatedAtMs: now,
    }).onConflictDoUpdate({
      target: [customerOrderHistory.restaurantId, customerOrderHistory.orderId],
      set: { orderStatus: order.status, paymentStatus: order.paymentStatus, updatedAtMs: now },
    });
  } else {
    const db = ensureSqliteCrmSchema();
    const existingCust = db
      .prepare('SELECT * FROM crm_customers WHERE restaurant_id = ? AND mobile_e164 = ?')
      .get(order.restaurantId, mobileE164) as Record<string, unknown> | undefined;
    const existingHist = db
      .prepare('SELECT id FROM crm_customer_order_history WHERE restaurant_id = ? AND order_id = ?')
      .get(order.restaurantId, order.id) as { id: string } | undefined;

    if (!existingCust) {
      isFirstOrder = true;
      recordedNewOrder = true;
      const favs = mergeFavoriteItems([], order.items);
      db.prepare(`
        INSERT OR IGNORE INTO crm_customers (
          id, restaurant_id, customer_name, country_code, mobile_raw, mobile_e164,
          whatsapp_raw, whatsapp_e164, email, first_order_at_ms, last_order_at_ms,
          total_orders, total_spending, avg_order_value, transactional_consent, marketing_consent,
          consent_version, consent_source, consent_updated_at_ms, status, favorite_items_json,
          created_at_ms, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)
      `).run(
        customerId,
        order.restaurantId,
        order.customerName,
        countryCode,
        order.customerPhone,
        mobileE164,
        whatsappRaw,
        whatsappE164,
        emailClean,
        order.createdAtMs,
        order.createdAtMs,
        order.totalAmount,
        order.totalAmount,
        order.whatsappUpdatesConsent ? 1 : 0,
        order.whatsappMarketingConsent ? 1 : 0,
        consentVersion,
        consentSource,
        order.whatsappUpdatesConsent || order.whatsappMarketingConsent ? now : null,
        JSON.stringify(favs),
        now,
        now,
      );
    } else if (!existingHist) {
      recordedNewOrder = true;
      const prevOrders = Number(existingCust.total_orders || 0);
      totalOrdersNow = prevOrders + 1;
      const nextSpend = Math.round((Number(existingCust.total_spending || 0) + order.totalAmount) * 100) / 100;
      let prevFavs: { name: string; count: number }[] = [];
      try { prevFavs = JSON.parse(String(existingCust.favorite_items_json || '[]')); } catch {}
      const favs = mergeFavoriteItems(prevFavs, order.items);
      db.prepare(`
        UPDATE crm_customers SET
          customer_name = ?,
          country_code = ?,
          whatsapp_raw = ?,
          whatsapp_e164 = ?,
          email = COALESCE(?, email),
          last_order_at_ms = MAX(COALESCE(last_order_at_ms, 0), ?),
          total_orders = ?,
          total_spending = ?,
          avg_order_value = ?,
          transactional_consent = CASE WHEN ? = 1 THEN 1 ELSE transactional_consent END,
          marketing_consent = CASE WHEN ? = 1 THEN 1 ELSE marketing_consent END,
          consent_version = CASE WHEN ? = 1 OR ? = 1 THEN ? ELSE consent_version END,
          consent_source = CASE WHEN ? = 1 OR ? = 1 THEN ? ELSE consent_source END,
          consent_updated_at_ms = CASE WHEN ? = 1 OR ? = 1 THEN ? ELSE consent_updated_at_ms END,
          favorite_items_json = ?,
          updated_at_ms = ?
        WHERE id = ?
      `).run(
        order.customerName || String(existingCust.customer_name),
        countryCode,
        whatsappRaw,
        whatsappE164,
        emailClean,
        order.createdAtMs,
        totalOrdersNow,
        nextSpend,
        Math.round((nextSpend / totalOrdersNow) * 100) / 100,
        order.whatsappUpdatesConsent ? 1 : 0,
        order.whatsappMarketingConsent ? 1 : 0,
        order.whatsappUpdatesConsent ? 1 : 0,
        order.whatsappMarketingConsent ? 1 : 0,
        consentVersion,
        order.whatsappUpdatesConsent ? 1 : 0,
        order.whatsappMarketingConsent ? 1 : 0,
        consentSource,
        order.whatsappUpdatesConsent ? 1 : 0,
        order.whatsappMarketingConsent ? 1 : 0,
        now,
        JSON.stringify(favs),
        now,
        String(existingCust.id),
      );
    }

    if (order.whatsappUpdatesConsent) {
      db.prepare(`
        INSERT OR IGNORE INTO crm_customer_consents (
          id, restaurant_id, customer_id, consent_type, status, consent_version,
          consent_source, consent_text_snapshot, phone_e164, created_at_ms
        ) VALUES (?, ?, ?, 'transactional', 'granted', ?, ?, ?, ?, ?)
      `).run(
        `cns-${order.id}-tx`,
        order.restaurantId,
        customerId,
        consentVersion,
        consentSource,
        'I agree to receive order confirmations, preparation updates, and order-related notifications on WhatsApp.',
        whatsappE164,
        now,
      );
    }
    if (order.whatsappMarketingConsent) {
      db.prepare(`
        INSERT OR IGNORE INTO crm_customer_consents (
          id, restaurant_id, customer_id, consent_type, status, consent_version,
          consent_source, consent_text_snapshot, phone_e164, created_at_ms
        ) VALUES (?, ?, ?, 'marketing', 'granted', ?, ?, ?, ?, ?)
      `).run(
        `cns-${order.id}-mkt`,
        order.restaurantId,
        customerId,
        consentVersion,
        consentSource,
        'I would like to receive restaurant offers, discounts, new menu announcements, and promotional messages on WhatsApp.',
        whatsappE164,
        now,
      );
    }

    db.prepare(`
      INSERT INTO crm_customer_order_history (
        id, restaurant_id, customer_id, order_id, order_number, branch_id, order_status,
        payment_status, subtotal, discount_amount, tax_amount, total_amount, items_json,
        attribution_type, ordered_at_ms, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'organic', ?, ?)
      ON CONFLICT(restaurant_id, order_id) DO UPDATE SET
        order_status = excluded.order_status,
        payment_status = excluded.payment_status,
        updated_at_ms = excluded.updated_at_ms
    `).run(
      `coh-${order.id}`,
      order.restaurantId,
      customerId,
      order.id,
      order.orderNumber,
      order.branchId ?? null,
      order.status,
      order.paymentStatus,
      order.subtotal,
      order.discountAmount ?? 0,
      order.taxAmount,
      order.totalAmount,
      JSON.stringify(order.items),
      order.createdAtMs,
      now,
    );
  }

  // Idempotent coupon redemption tracking on new order
  const couponDiscountApplied = Math.max(0, (order.discountAmount || 0) - (order.loyaltyDiscountAmount || 0));
  if (recordedNewOrder && order.couponCode && couponDiscountApplied > 0) {
    await recordCouponRedemption(order.restaurantId, order.couponCode, customerId, order.id, couponDiscountApplied);
  }

  // Idempotent loyalty earn / redeem / welcome / milestone / reversal
  if (loyalty.enabled) {
    const expiresAtMs = loyalty.pointsExpiryDays > 0 ? now + loyalty.pointsExpiryDays * 86_400_000 : null;
    if (isCancelledOrRefunded) {
      const earnedForOrder = Math.floor(order.totalAmount / Math.max(1, loyalty.spendUnitAmount)) * loyalty.pointsPerUnit;
      if (earnedForOrder > 0) {
        await adjustLoyaltyPoints({
          restaurantId: order.restaurantId,
          customerId,
          pointsDelta: -earnedForOrder,
          txType: 'reverse',
          idempotencyKey: `reverse:${order.id}`,
          orderId: order.id,
          summary: `Reversed points for ${order.status === 'cancelled' ? 'cancelled' : 'refunded'} order ${order.orderNumber}`,
          actorId: 'system',
        });
      }
      if ((order.loyaltyPointsRedeemed || 0) > 0) {
        const redeemedPts = Math.floor(order.loyaltyPointsRedeemed || 0);
        await adjustLoyaltyPoints({
          restaurantId: order.restaurantId,
          customerId,
          pointsDelta: redeemedPts,
          txType: 'manual_adjust',
          idempotencyKey: `refund_redeem:${order.id}`,
          orderId: order.id,
          summary: `Restored redeemed points for ${order.status === 'cancelled' ? 'cancelled' : 'refunded'} order ${order.orderNumber}`,
          actorId: 'system',
          expiresAtMs,
        });
      }
    } else if (recordedNewOrder) {
      // Idempotent redemption (clamped safely to available balance & rules)
      if ((order.loyaltyPointsRedeemed || 0) > 0) {
        const requested = Math.floor(order.loyaltyPointsRedeemed || 0);
        const profileNow = await getCustomerProfile(order.restaurantId, customerId);
        const available = profileNow?.customer.loyaltyPoints || 0;
        const unit = Math.max(1, loyalty.redeemPointsUnit);
        const maxRedeemable = available >= loyalty.minRedeemPoints ? Math.floor(available / unit) * unit : 0;
        const redeemPts = Math.min(requested, maxRedeemable);
        if (redeemPts > 0) {
          await adjustLoyaltyPoints({
            restaurantId: order.restaurantId,
            customerId,
            pointsDelta: -redeemPts,
            txType: 'redeem',
            idempotencyKey: `redeem:${order.id}`,
            orderId: order.id,
            summary: `Redeemed ${redeemPts} pts on order ${order.orderNumber}`,
            actorId: 'customer',
          });
        }
      }
      const basePoints = Math.floor(order.totalAmount / Math.max(1, loyalty.spendUnitAmount)) * loyalty.pointsPerUnit;
      if (basePoints > 0) {
        const res = await adjustLoyaltyPoints({
          restaurantId: order.restaurantId,
          customerId,
          pointsDelta: basePoints,
          txType: 'earn',
          idempotencyKey: `earn:${order.id}`,
          orderId: order.id,
          summary: `Earned from order ${order.orderNumber}`,
          actorId: 'system',
          expiresAtMs,
        });
        if (res.applied) pointsEarned += basePoints;
      }
      if (isFirstOrder && loyalty.welcomeBonusPoints > 0) {
        const res = await adjustLoyaltyPoints({
          restaurantId: order.restaurantId,
          customerId,
          pointsDelta: loyalty.welcomeBonusPoints,
          txType: 'welcome_bonus',
          idempotencyKey: `welcome:${customerId}`,
          orderId: order.id,
          summary: `Welcome bonus on first order (${order.orderNumber})`,
          actorId: 'system',
          expiresAtMs,
        });
        if (res.applied) pointsEarned += loyalty.welcomeBonusPoints;
      }
      if (
        loyalty.milestoneOrderCount > 0 &&
        loyalty.milestoneBonusPoints > 0 &&
        totalOrdersNow === loyalty.milestoneOrderCount
      ) {
        const res = await adjustLoyaltyPoints({
          restaurantId: order.restaurantId,
          customerId,
          pointsDelta: loyalty.milestoneBonusPoints,
          txType: 'milestone_bonus',
          idempotencyKey: `milestone:${customerId}:${totalOrdersNow}`,
          orderId: order.id,
          summary: `${totalOrdersNow}th order milestone bonus`,
          actorId: 'system',
          expiresAtMs,
        });
        if (res.applied) pointsEarned += loyalty.milestoneBonusPoints;
      }
    }
  }

  return { customerId, pointsEarned, isFirstOrder };
}

export async function listCrmCustomers(params: {
  restaurantId: string;
  search?: string;
  segment?: string;
  marketingConsent?: 'all' | 'granted' | 'declined';
  page?: number;
  pageSize?: number;
}): Promise<{ customers: CrmCustomer[]; total: number; page: number; pageSize: number }> {
  await ensureTenantCrmDefaults(params.restaurantId);
  const page = Math.max(1, params.page || 1);
  const pageSize = Math.min(100, Math.max(1, params.pageSize || 25));
  let all: CrmCustomer[] = [];

  const pgDb = await ensurePgReady();
  if (pgDb) {
    const custRows = await pgDb
      .select()
      .from(customers)
      .where(eq(customers.restaurantId, params.restaurantId))
      .orderBy(desc(customers.lastOrderAtMs));
    const acctRows = await pgDb
      .select()
      .from(loyaltyAccounts)
      .where(eq(loyaltyAccounts.restaurantId, params.restaurantId));
    const supRows = await pgDb
      .select()
      .from(whatsappSuppressionList)
      .where(eq(whatsappSuppressionList.restaurantId, params.restaurantId));
    const acctMap = new Map(acctRows.map((a) => [a.customerId, a]));
    const supSet = new Set(supRows.map((s) => s.whatsappE164));

    all = custRows.map((c) => {
      const acct = acctMap.get(c.id);
      return {
        id: c.id,
        restaurantId: c.restaurantId,
        customerName: c.customerName,
        countryCode: c.countryCode,
        mobileRaw: c.mobileRaw,
        mobileE164: c.mobileE164,
        whatsappRaw: c.whatsappRaw,
        whatsappE164: c.whatsappE164,
        email: c.email,
        birthdayMmdd: c.birthdayMmdd,
        firstOrderAtMs: c.firstOrderAtMs,
        lastOrderAtMs: c.lastOrderAtMs,
        totalOrders: c.totalOrders,
        totalSpending: c.totalSpending,
        avgOrderValue: c.avgOrderValue,
        transactionalConsent: c.transactionalConsent,
        marketingConsent: c.marketingConsent,
        consentVersion: c.consentVersion,
        consentSource: c.consentSource,
        consentUpdatedAtMs: c.consentUpdatedAtMs,
        status: c.status,
        favoriteItems: (c.favoriteItemsJson as { name: string; count: number }[]) || [],
        notes: c.notes,
        loyaltyPoints: acct?.pointsBalance || 0,
        tier: acct?.tier || 'Bronze',
        segment: computeSegment(c.totalOrders, c.totalSpending, c.lastOrderAtMs),
        suppressed: Boolean(c.whatsappE164 && supSet.has(c.whatsappE164)),
        createdAtMs: c.createdAtMs,
        updatedAtMs: c.updatedAtMs,
      };
    });
  } else {
    const db = ensureSqliteCrmSchema();
    const custRows = db
      .prepare('SELECT * FROM crm_customers WHERE restaurant_id = ? ORDER BY COALESCE(last_order_at_ms, created_at_ms) DESC')
      .all(params.restaurantId) as Record<string, unknown>[];
    const acctRows = db
      .prepare('SELECT * FROM crm_loyalty_accounts WHERE restaurant_id = ?')
      .all(params.restaurantId) as Record<string, unknown>[];
    const supRows = db
      .prepare('SELECT whatsapp_e164 FROM crm_whatsapp_suppression_list WHERE restaurant_id = ?')
      .all(params.restaurantId) as { whatsapp_e164: string }[];
    const acctMap = new Map(acctRows.map((a) => [String(a.customer_id), a]));
    const supSet = new Set(supRows.map((s) => s.whatsapp_e164));

    all = custRows.map((c) => {
      const id = String(c.id);
      const acct = acctMap.get(id);
      const totalOrders = Number(c.total_orders || 0);
      const totalSpending = Number(c.total_spending || 0);
      const lastOrderAtMs = c.last_order_at_ms ? Number(c.last_order_at_ms) : null;
      const waE164 = c.whatsapp_e164 ? String(c.whatsapp_e164) : null;
      let favs: { name: string; count: number }[] = [];
      try { favs = JSON.parse(String(c.favorite_items_json || '[]')); } catch {}
      return {
        id,
        restaurantId: String(c.restaurant_id),
        customerName: String(c.customer_name),
        countryCode: String(c.country_code || '+91'),
        mobileRaw: String(c.mobile_raw),
        mobileE164: String(c.mobile_e164),
        whatsappRaw: c.whatsapp_raw ? String(c.whatsapp_raw) : null,
        whatsappE164: waE164,
        email: c.email ? String(c.email) : null,
        birthdayMmdd: c.birthday_mmdd ? String(c.birthday_mmdd) : null,
        firstOrderAtMs: c.first_order_at_ms ? Number(c.first_order_at_ms) : null,
        lastOrderAtMs,
        totalOrders,
        totalSpending,
        avgOrderValue: Number(c.avg_order_value || 0),
        transactionalConsent: Boolean(c.transactional_consent),
        marketingConsent: Boolean(c.marketing_consent),
        consentVersion: c.consent_version ? String(c.consent_version) : null,
        consentSource: c.consent_source ? String(c.consent_source) : null,
        consentUpdatedAtMs: c.consent_updated_at_ms ? Number(c.consent_updated_at_ms) : null,
        status: String(c.status || 'active'),
        favoriteItems: favs,
        notes: c.notes ? String(c.notes) : null,
        loyaltyPoints: acct ? Number(acct.points_balance || 0) : 0,
        tier: acct ? String(acct.tier || 'Bronze') : 'Bronze',
        segment: computeSegment(totalOrders, totalSpending, lastOrderAtMs),
        suppressed: Boolean(waE164 && supSet.has(waE164)),
        createdAtMs: Number(c.created_at_ms),
        updatedAtMs: Number(c.updated_at_ms),
      };
    });
  }

  let filtered = all;
  if (params.search?.trim()) {
    const q = params.search.trim().toLowerCase();
    filtered = filtered.filter(
      (c) =>
        c.customerName.toLowerCase().includes(q) ||
        c.mobileE164.toLowerCase().includes(q) ||
        (c.whatsappE164 || '').toLowerCase().includes(q) ||
        (c.email || '').toLowerCase().includes(q),
    );
  }
  if (params.segment && params.segment !== 'All') {
    filtered = filtered.filter((c) => c.segment === params.segment);
  }
  if (params.marketingConsent === 'granted') {
    filtered = filtered.filter((c) => c.marketingConsent && !c.suppressed);
  } else if (params.marketingConsent === 'declined') {
    filtered = filtered.filter((c) => !c.marketingConsent || c.suppressed);
  }

  const total = filtered.length;
  const start = (page - 1) * pageSize;
  return {
    customers: filtered.slice(start, start + pageSize),
    total,
    page,
    pageSize,
  };
}

export async function getCustomerProfile(restaurantId: string, customerId: string) {
  const { customers: list } = await listCrmCustomers({ restaurantId, page: 1, pageSize: 5000 });
  const customer = list.find((c) => c.id === customerId);
  if (!customer) return null;

  const pgDb = await ensurePgReady();
  if (pgDb) {
    const [orderRows, consentRows, loyaltyRows, msgRows] = await Promise.all([
      pgDb.select().from(customerOrderHistory)
        .where(and(eq(customerOrderHistory.restaurantId, restaurantId), eq(customerOrderHistory.customerId, customerId)))
        .orderBy(desc(customerOrderHistory.orderedAtMs)).limit(50),
      pgDb.select().from(customerConsents)
        .where(and(eq(customerConsents.restaurantId, restaurantId), eq(customerConsents.customerId, customerId)))
        .orderBy(desc(customerConsents.createdAtMs)).limit(50),
      pgDb.select().from(loyaltyTransactions)
        .where(and(eq(loyaltyTransactions.restaurantId, restaurantId), eq(loyaltyTransactions.customerId, customerId)))
        .orderBy(desc(loyaltyTransactions.createdAtMs)).limit(50),
      pgDb.select().from(whatsappMessageLogs)
        .where(and(eq(whatsappMessageLogs.restaurantId, restaurantId), eq(whatsappMessageLogs.customerId, customerId)))
        .orderBy(desc(whatsappMessageLogs.createdAtMs)).limit(50),
    ]);
    return {
      customer,
      orderHistory: orderRows,
      consents: consentRows,
      loyaltyLedger: loyaltyRows,
      messages: msgRows,
    };
  }

  const db = ensureSqliteCrmSchema();
  const orderHistory = db
    .prepare('SELECT * FROM crm_customer_order_history WHERE restaurant_id = ? AND customer_id = ? ORDER BY ordered_at_ms DESC LIMIT 50')
    .all(restaurantId, customerId)
    .map((r: any) => ({
      id: r.id,
      orderId: r.order_id,
      orderNumber: r.order_number,
      orderStatus: r.order_status,
      paymentStatus: r.payment_status,
      subtotal: Number(r.subtotal),
      discountAmount: Number(r.discount_amount),
      taxAmount: Number(r.tax_amount),
      totalAmount: Number(r.total_amount),
      itemsJson: JSON.parse(String(r.items_json || '[]')),
      orderedAtMs: Number(r.ordered_at_ms),
    }));
  const consents = db
    .prepare('SELECT * FROM crm_customer_consents WHERE restaurant_id = ? AND customer_id = ? ORDER BY created_at_ms DESC LIMIT 50')
    .all(restaurantId, customerId)
    .map((r: any) => ({
      id: r.id,
      consentType: r.consent_type,
      status: r.status,
      consentVersion: r.consent_version,
      consentSource: r.consent_source,
      consentTextSnapshot: r.consent_text_snapshot,
      phoneE164: r.phone_e164,
      createdAtMs: Number(r.created_at_ms),
    }));
  const loyaltyLedger = db
    .prepare('SELECT * FROM crm_loyalty_transactions WHERE restaurant_id = ? AND customer_id = ? ORDER BY created_at_ms DESC LIMIT 50')
    .all(restaurantId, customerId)
    .map((r: any) => ({
      id: r.id,
      txType: r.tx_type,
      pointsDelta: Number(r.points_delta),
      balanceAfter: Number(r.balance_after),
      summary: r.summary,
      orderId: r.order_id,
      createdAtMs: Number(r.created_at_ms),
    }));
  const messages = db
    .prepare('SELECT * FROM crm_whatsapp_message_logs WHERE restaurant_id = ? AND customer_id = ? ORDER BY created_at_ms DESC LIMIT 50')
    .all(restaurantId, customerId)
    .map(mapSqliteMsgLog);

  return { customer, orderHistory, consents, loyaltyLedger, messages };
}

export async function updateCustomerConsent(params: {
  restaurantId: string;
  customerId: string;
  consentType: 'transactional' | 'marketing';
  status: 'granted' | 'withdrawn';
  source: string;
}): Promise<boolean> {
  const now = Date.now();
  const profile = await getCustomerProfile(params.restaurantId, params.customerId);
  if (!profile) return false;
  const phoneE164 = profile.customer.whatsappE164 || profile.customer.mobileE164;

  const pgDb = await ensurePgReady();
  if (pgDb) {
    await pgDb.update(customers).set({
      ...(params.consentType === 'transactional'
        ? { transactionalConsent: params.status === 'granted' }
        : { marketingConsent: params.status === 'granted' }),
      consentUpdatedAtMs: now,
      consentSource: params.source,
      updatedAtMs: now,
    }).where(and(eq(customers.restaurantId, params.restaurantId), eq(customers.id, params.customerId)));

    await pgDb.insert(customerConsents).values({
      id: `cns-${crypto.randomBytes(6).toString('hex')}`,
      restaurantId: params.restaurantId,
      customerId: params.customerId,
      consentType: params.consentType,
      status: params.status,
      consentVersion: CONSENT_VERSION,
      consentSource: params.source,
      consentTextSnapshot: params.status === 'granted' ? 'Consent granted' : 'Consent withdrawn',
      phoneE164,
      createdAtMs: now,
    });
  } else {
    const db = ensureSqliteCrmSchema();
    const col = params.consentType === 'transactional' ? 'transactional_consent' : 'marketing_consent';
    db.prepare(`UPDATE crm_customers SET ${col} = ?, consent_updated_at_ms = ?, consent_source = ?, updated_at_ms = ? WHERE restaurant_id = ? AND id = ?`).run(
      params.status === 'granted' ? 1 : 0,
      now,
      params.source,
      now,
      params.restaurantId,
      params.customerId,
    );
    db.prepare(`
      INSERT INTO crm_customer_consents (
        id, restaurant_id, customer_id, consent_type, status, consent_version,
        consent_source, consent_text_snapshot, phone_e164, created_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      `cns-${crypto.randomBytes(6).toString('hex')}`,
      params.restaurantId,
      params.customerId,
      params.consentType,
      params.status,
      CONSENT_VERSION,
      params.source,
      params.status === 'granted' ? 'Consent granted' : 'Consent withdrawn',
      phoneE164,
      now,
    );
  }

  if (params.consentType === 'marketing' && params.status === 'withdrawn') {
    await addToSuppressionList(params.restaurantId, phoneE164, 'withdrawn_marketing_consent', params.source);
  } else if (params.consentType === 'marketing' && params.status === 'granted') {
    await removeFromSuppressionList(params.restaurantId, phoneE164);
  }
  return true;
}

export async function addToSuppressionList(
  restaurantId: string,
  whatsappE164: string,
  reason: string,
  source: string,
): Promise<void> {
  const normalized = normalizeE164(whatsappE164);
  if (!normalized) return;
  const now = Date.now();
  const id = `sup-${crypto.createHash('sha256').update(`${restaurantId}:${normalized}`).digest('hex').slice(0, 14)}`;
  const pgDb = await ensurePgReady();
  if (pgDb) {
    await pgDb.insert(whatsappSuppressionList).values({
      id,
      restaurantId,
      whatsappE164: normalized,
      reason,
      source,
      createdAtMs: now,
    }).onConflictDoNothing();
    await pgDb.update(customers).set({ marketingConsent: false, updatedAtMs: now }).where(
      and(eq(customers.restaurantId, restaurantId), eq(customers.whatsappE164, normalized)),
    );
    return;
  }
  const db = ensureSqliteCrmSchema();
  db.prepare(`
    INSERT OR IGNORE INTO crm_whatsapp_suppression_list (id, restaurant_id, whatsapp_e164, reason, source, created_at_ms)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, restaurantId, normalized, reason, source, now);
  db.prepare(`
    UPDATE crm_customers SET marketing_consent = 0, updated_at_ms = ?
    WHERE restaurant_id = ? AND whatsapp_e164 = ?
  `).run(now, restaurantId, normalized);
}

export async function removeFromSuppressionList(restaurantId: string, whatsappE164: string): Promise<void> {
  const normalized = normalizeE164(whatsappE164);
  if (!normalized) return;
  const pgDb = await ensurePgReady();
  if (pgDb) {
    await pgDb.delete(whatsappSuppressionList).where(
      and(eq(whatsappSuppressionList.restaurantId, restaurantId), eq(whatsappSuppressionList.whatsappE164, normalized)),
    );
    return;
  }
  const db = ensureSqliteCrmSchema();
  db.prepare('DELETE FROM crm_whatsapp_suppression_list WHERE restaurant_id = ? AND whatsapp_e164 = ?').run(restaurantId, normalized);
}

export async function isNumberSuppressed(restaurantId: string, whatsappE164: string): Promise<boolean> {
  const normalized = normalizeE164(whatsappE164);
  if (!normalized) return true;
  const pgDb = await ensurePgReady();
  if (pgDb) {
    const rows = await pgDb.select({ id: whatsappSuppressionList.id }).from(whatsappSuppressionList).where(
      and(eq(whatsappSuppressionList.restaurantId, restaurantId), eq(whatsappSuppressionList.whatsappE164, normalized)),
    ).limit(1);
    return rows.length > 0;
  }
  const db = ensureSqliteCrmSchema();
  const row = db.prepare('SELECT id FROM crm_whatsapp_suppression_list WHERE restaurant_id = ? AND whatsapp_e164 = ?').get(restaurantId, normalized);
  return Boolean(row);
}

export async function listSuppressionList(restaurantId: string): Promise<SuppressionEntry[]> {
  const pgDb = await ensurePgReady();
  if (pgDb) {
    return pgDb.select().from(whatsappSuppressionList)
      .where(eq(whatsappSuppressionList.restaurantId, restaurantId))
      .orderBy(desc(whatsappSuppressionList.createdAtMs));
  }
  const db = ensureSqliteCrmSchema();
  return (db.prepare('SELECT * FROM crm_whatsapp_suppression_list WHERE restaurant_id = ? ORDER BY created_at_ms DESC').all(restaurantId) as any[]).map((r) => ({
    id: r.id,
    restaurantId: r.restaurant_id,
    whatsappE164: r.whatsapp_e164,
    reason: r.reason,
    source: r.source,
    createdAtMs: Number(r.created_at_ms),
  }));
}

export async function listCoupons(restaurantId: string): Promise<CouponRecord[]> {
  await ensureTenantCrmDefaults(restaurantId);
  const pgDb = await ensurePgReady();
  if (pgDb) {
    const rows = await pgDb.select().from(coupons).where(eq(coupons.restaurantId, restaurantId)).orderBy(desc(coupons.createdAtMs));
    return rows.map((r) => ({ ...r, discountType: r.discountType === 'flat' ? 'flat' : 'percent' }));
  }
  const db = ensureSqliteCrmSchema();
  return (db.prepare('SELECT * FROM crm_coupons WHERE restaurant_id = ? ORDER BY created_at_ms DESC').all(restaurantId) as any[]).map((r) => ({
    id: r.id,
    restaurantId: r.restaurant_id,
    code: r.code,
    title: r.title,
    discountType: r.discount_type === 'flat' ? 'flat' : 'percent',
    discountValue: Number(r.discount_value),
    minOrderAmount: Number(r.min_order_amount),
    maxDiscountAmount: r.max_discount_amount != null ? Number(r.max_discount_amount) : null,
    usageLimitTotal: r.usage_limit_total != null ? Number(r.usage_limit_total) : null,
    usageLimitPerCustomer: Number(r.usage_limit_per_customer || 1),
    usedCount: Number(r.used_count || 0),
    validFromMs: r.valid_from_ms != null ? Number(r.valid_from_ms) : null,
    validUntilMs: r.valid_until_ms != null ? Number(r.valid_until_ms) : null,
    targetSegment: r.target_segment || null,
    active: Boolean(r.active),
    createdAtMs: Number(r.created_at_ms),
  }));
}

export async function upsertCoupon(
  restaurantId: string,
  input: Omit<CouponRecord, 'id' | 'restaurantId' | 'usedCount' | 'createdAtMs'> & { id?: string },
): Promise<CouponRecord> {
  const now = Date.now();
  const code = input.code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  const id = input.id || `cpn-${crypto.randomBytes(6).toString('hex')}`;
  const pgDb = await ensurePgReady();
  if (pgDb) {
    const existing = await pgDb.select().from(coupons).where(eq(coupons.id, id)).limit(1);
    const usedCount = existing[0]?.usedCount || 0;
    await pgDb.insert(coupons).values({
      id,
      restaurantId,
      code,
      title: input.title.trim(),
      discountType: input.discountType,
      discountValue: input.discountValue,
      minOrderAmount: input.minOrderAmount || 0,
      maxDiscountAmount: input.maxDiscountAmount ?? null,
      usageLimitTotal: input.usageLimitTotal ?? null,
      usageLimitPerCustomer: input.usageLimitPerCustomer || 1,
      usedCount,
      validFromMs: input.validFromMs ?? null,
      validUntilMs: input.validUntilMs ?? null,
      targetSegment: input.targetSegment ?? null,
      active: input.active,
      createdAtMs: existing[0]?.createdAtMs || now,
    }).onConflictDoUpdate({
      target: coupons.id,
      set: {
        code,
        title: input.title.trim(),
        discountType: input.discountType,
        discountValue: input.discountValue,
        minOrderAmount: input.minOrderAmount || 0,
        maxDiscountAmount: input.maxDiscountAmount ?? null,
        usageLimitTotal: input.usageLimitTotal ?? null,
        usageLimitPerCustomer: input.usageLimitPerCustomer || 1,
        validFromMs: input.validFromMs ?? null,
        validUntilMs: input.validUntilMs ?? null,
        targetSegment: input.targetSegment ?? null,
        active: input.active,
      },
    });
    return { ...input, id, restaurantId, code, usedCount, createdAtMs: existing[0]?.createdAtMs || now };
  }
  const db = ensureSqliteCrmSchema();
  const existing = db.prepare('SELECT used_count, created_at_ms FROM crm_coupons WHERE id = ?').get(id) as { used_count: number; created_at_ms: number } | undefined;
  db.prepare(`
    INSERT INTO crm_coupons (
      id, restaurant_id, code, title, discount_type, discount_value, min_order_amount,
      max_discount_amount, usage_limit_total, usage_limit_per_customer, used_count,
      valid_from_ms, valid_until_ms, target_segment, active, created_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      code = excluded.code,
      title = excluded.title,
      discount_type = excluded.discount_type,
      discount_value = excluded.discount_value,
      min_order_amount = excluded.min_order_amount,
      max_discount_amount = excluded.max_discount_amount,
      usage_limit_total = excluded.usage_limit_total,
      usage_limit_per_customer = excluded.usage_limit_per_customer,
      valid_from_ms = excluded.valid_from_ms,
      valid_until_ms = excluded.valid_until_ms,
      target_segment = excluded.target_segment,
      active = excluded.active
  `).run(
    id,
    restaurantId,
    code,
    input.title.trim(),
    input.discountType,
    input.discountValue,
    input.minOrderAmount || 0,
    input.maxDiscountAmount ?? null,
    input.usageLimitTotal ?? null,
    input.usageLimitPerCustomer || 1,
    existing?.used_count || 0,
    input.validFromMs ?? null,
    input.validUntilMs ?? null,
    input.targetSegment ?? null,
    input.active ? 1 : 0,
    existing?.created_at_ms || now,
  );
  return { ...input, id, restaurantId, code, usedCount: existing?.used_count || 0, createdAtMs: existing?.created_at_ms || now };
}

export async function deleteCoupon(restaurantId: string, couponId: string): Promise<boolean> {
  const pgDb = await ensurePgReady();
  if (pgDb) {
    await pgDb.delete(coupons).where(and(eq(coupons.restaurantId, restaurantId), eq(coupons.id, couponId)));
    return true;
  }
  const db = ensureSqliteCrmSchema();
  db.prepare('DELETE FROM crm_coupons WHERE restaurant_id = ? AND id = ?').run(restaurantId, couponId);
  return true;
}

export async function validateCouponForOrder(
  restaurantId: string,
  codeRaw: string,
  subtotal: number,
): Promise<{ valid: boolean; coupon?: CouponRecord; discountAmount: number; message: string }> {
  const code = codeRaw.trim().toUpperCase();
  const list = await listCoupons(restaurantId);
  const coupon = list.find((c) => c.code === code);
  if (!coupon || !coupon.active) {
    return { valid: false, discountAmount: 0, message: 'Invalid or inactive coupon code.' };
  }
  const now = Date.now();
  if (coupon.validFromMs && now < coupon.validFromMs) {
    return { valid: false, discountAmount: 0, message: 'This coupon is not active yet.' };
  }
  if (coupon.validUntilMs && now > coupon.validUntilMs) {
    return { valid: false, discountAmount: 0, message: 'This coupon has expired.' };
  }
  if (coupon.usageLimitTotal !== null && coupon.usedCount >= coupon.usageLimitTotal) {
    return { valid: false, discountAmount: 0, message: 'This coupon has reached its usage limit.' };
  }
  if (subtotal < coupon.minOrderAmount) {
    return { valid: false, discountAmount: 0, message: `Minimum order of ${coupon.minOrderAmount} required for ${coupon.code}.` };
  }
  let discount = coupon.discountType === 'percent'
    ? Math.round(subtotal * (coupon.discountValue / 100) * 100) / 100
    : coupon.discountValue;
  if (coupon.maxDiscountAmount !== null && discount > coupon.maxDiscountAmount) {
    discount = coupon.maxDiscountAmount;
  }
  discount = Math.min(subtotal, Math.max(0, discount));
  return { valid: true, coupon, discountAmount: discount, message: `Applied ${coupon.code}: ${coupon.title}` };
}

async function recordCouponRedemption(
  restaurantId: string,
  code: string,
  customerId: string,
  orderId: string,
  discountApplied: number,
): Promise<void> {
  const list = await listCoupons(restaurantId);
  const coupon = list.find((c) => c.code === code.trim().toUpperCase());
  if (!coupon) return;
  const now = Date.now();
  const pgDb = await ensurePgReady();
  if (pgDb) {
    const inserted = await pgDb.insert(couponRedemptions).values({
      id: `cr-${orderId}-${coupon.id}`,
      restaurantId,
      couponId: coupon.id,
      customerId,
      orderId,
      discountApplied,
      status: 'applied',
      redeemedAtMs: now,
    }).onConflictDoNothing().returning({ id: couponRedemptions.id });
    if (inserted.length > 0) {
      await pgDb.update(coupons).set({ usedCount: sql`${coupons.usedCount} + 1` }).where(eq(coupons.id, coupon.id));
    }
    return;
  }
  const db = ensureSqliteCrmSchema();
  const info = db.prepare(`
    INSERT OR IGNORE INTO crm_coupon_redemptions (
      id, restaurant_id, coupon_id, customer_id, order_id, discount_applied, status, redeemed_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, 'applied', ?)
  `).run(`cr-${orderId}-${coupon.id}`, restaurantId, coupon.id, customerId, orderId, discountApplied, now);
  if (info.changes > 0) {
    db.prepare('UPDATE crm_coupons SET used_count = used_count + 1 WHERE id = ?').run(coupon.id);
  }
}

export async function getWhatsappSettingsPublic(restaurantId: string): Promise<WhatsappConfigPublic> {
  const persistent = Boolean((process.env.WHATSAPP_ENCRYPTION_KEY || process.env.BACKUP_ENCRYPTION_KEY || '').trim());
  const pgDb = await ensurePgReady();
  if (pgDb) {
    const rows = await pgDb.select().from(whatsappSettings).where(eq(whatsappSettings.restaurantId, restaurantId)).limit(1);
    const r = rows[0];
    return {
      restaurantId,
      enabled: Boolean(r?.enabled),
      phoneNumberId: r?.phoneNumberId || '',
      wabaId: r?.wabaId || '',
      graphApiVersion: r?.graphApiVersion || 'v22.0',
      hasAccessToken: Boolean(r?.encryptedAccessToken),
      hasAppSecret: Boolean(r?.encryptedAppSecret),
      hasWebhookVerifyToken: Boolean(r?.encryptedWebhookVerifyToken),
      lastHealthStatus: r?.lastHealthStatus || null,
      lastHealthCheckedAtMs: r?.lastHealthCheckedAtMs || null,
      updatedAtMs: r?.updatedAtMs || 0,
      encryptionKeyPersistent: persistent,
    };
  }
  const db = ensureSqliteCrmSchema();
  const r = db.prepare('SELECT * FROM crm_whatsapp_settings WHERE restaurant_id = ?').get(restaurantId) as Record<string, unknown> | undefined;
  return {
    restaurantId,
    enabled: Boolean(r?.enabled),
    phoneNumberId: r?.phone_number_id ? String(r.phone_number_id) : '',
    wabaId: r?.waba_id ? String(r.waba_id) : '',
    graphApiVersion: r?.graph_api_version ? String(r.graph_api_version) : 'v22.0',
    hasAccessToken: Boolean(r?.encrypted_access_token),
    hasAppSecret: Boolean(r?.encrypted_app_secret),
    hasWebhookVerifyToken: Boolean(r?.encrypted_webhook_verify_token),
    lastHealthStatus: r?.last_health_status ? String(r.last_health_status) : null,
    lastHealthCheckedAtMs: r?.last_health_checked_at_ms ? Number(r.last_health_checked_at_ms) : null,
    updatedAtMs: r?.updated_at_ms ? Number(r.updated_at_ms) : 0,
    encryptionKeyPersistent: persistent,
  };
}

export async function getWhatsappSettingsSecret(restaurantId: string): Promise<WhatsappConfigSecret> {
  const pgDb = await ensurePgReady();
  if (pgDb) {
    const rows = await pgDb.select().from(whatsappSettings).where(eq(whatsappSettings.restaurantId, restaurantId)).limit(1);
    const r = rows[0];
    return {
      restaurantId,
      enabled: Boolean(r?.enabled),
      phoneNumberId: r?.phoneNumberId || '',
      wabaId: r?.wabaId || '',
      graphApiVersion: r?.graphApiVersion || 'v22.0',
      accessToken: decryptSecret(r?.encryptedAccessToken),
      appSecret: decryptSecret(r?.encryptedAppSecret),
      webhookVerifyToken: decryptSecret(r?.encryptedWebhookVerifyToken),
    };
  }
  const db = ensureSqliteCrmSchema();
  const r = db.prepare('SELECT * FROM crm_whatsapp_settings WHERE restaurant_id = ?').get(restaurantId) as Record<string, unknown> | undefined;
  return {
    restaurantId,
    enabled: Boolean(r?.enabled),
    phoneNumberId: r?.phone_number_id ? String(r.phone_number_id) : '',
    wabaId: r?.waba_id ? String(r.waba_id) : '',
    graphApiVersion: r?.graph_api_version ? String(r.graph_api_version) : 'v22.0',
    accessToken: decryptSecret(r?.encrypted_access_token ? String(r.encrypted_access_token) : null),
    appSecret: decryptSecret(r?.encrypted_app_secret ? String(r.encrypted_app_secret) : null),
    webhookVerifyToken: decryptSecret(r?.encrypted_webhook_verify_token ? String(r.encrypted_webhook_verify_token) : null),
  };
}

export async function listConfiguredWebhookRestaurants(): Promise<WhatsappConfigSecret[]> {
  const pgDb = await ensurePgReady();
  if (pgDb) {
    const rows = await pgDb.select().from(whatsappSettings);
    return rows.map((r) => ({
      restaurantId: r.restaurantId,
      enabled: Boolean(r.enabled),
      phoneNumberId: r.phoneNumberId || '',
      wabaId: r.wabaId || '',
      graphApiVersion: r.graphApiVersion || 'v22.0',
      accessToken: decryptSecret(r.encryptedAccessToken),
      appSecret: decryptSecret(r.encryptedAppSecret),
      webhookVerifyToken: decryptSecret(r.encryptedWebhookVerifyToken),
    }));
  }
  const db = ensureSqliteCrmSchema();
  return (db.prepare('SELECT * FROM crm_whatsapp_settings').all() as Record<string, unknown>[]).map((r) => ({
    restaurantId: String(r.restaurant_id),
    enabled: Boolean(r.enabled),
    phoneNumberId: r.phone_number_id ? String(r.phone_number_id) : '',
    wabaId: r.waba_id ? String(r.waba_id) : '',
    graphApiVersion: r.graph_api_version ? String(r.graph_api_version) : 'v22.0',
    accessToken: decryptSecret(r.encrypted_access_token ? String(r.encrypted_access_token) : null),
    appSecret: decryptSecret(r.encrypted_app_secret ? String(r.encrypted_app_secret) : null),
    webhookVerifyToken: decryptSecret(r.encrypted_webhook_verify_token ? String(r.encrypted_webhook_verify_token) : null),
  }));
}

export async function saveWhatsappSettings(
  restaurantId: string,
  input: {
    enabled: boolean;
    phoneNumberId: string;
    wabaId: string;
    graphApiVersion: string;
    accessToken?: string;
    appSecret?: string;
    webhookVerifyToken?: string;
    clearAccessToken?: boolean;
    clearAppSecret?: boolean;
    clearWebhookVerifyToken?: boolean;
  },
  actorId: string,
): Promise<WhatsappConfigPublic> {
  const now = Date.now();
  const safeVersion = /^v\d+\.\d+$/.test(input.graphApiVersion.trim()) ? input.graphApiVersion.trim() : 'v22.0';
  const pgDb = await ensurePgReady();
  if (pgDb) {
    const existing = (await pgDb.select().from(whatsappSettings).where(eq(whatsappSettings.restaurantId, restaurantId)).limit(1))[0];
    const encryptedAccessToken = input.clearAccessToken
      ? null
      : input.accessToken?.trim()
        ? encryptSecret(input.accessToken.trim())
        : existing?.encryptedAccessToken ?? null;
    const encryptedAppSecret = input.clearAppSecret
      ? null
      : input.appSecret?.trim()
        ? encryptSecret(input.appSecret.trim())
        : existing?.encryptedAppSecret ?? null;
    const encryptedWebhookVerifyToken = input.clearWebhookVerifyToken
      ? null
      : input.webhookVerifyToken?.trim()
        ? encryptSecret(input.webhookVerifyToken.trim())
        : existing?.encryptedWebhookVerifyToken ?? null;

    await pgDb.insert(whatsappSettings).values({
      restaurantId,
      enabled: input.enabled,
      phoneNumberId: input.phoneNumberId.trim() || null,
      wabaId: input.wabaId.trim() || null,
      graphApiVersion: safeVersion,
      encryptedAccessToken,
      encryptedAppSecret,
      encryptedWebhookVerifyToken,
      updatedAtMs: now,
      updatedBy: actorId,
    }).onConflictDoUpdate({
      target: whatsappSettings.restaurantId,
      set: {
        enabled: input.enabled,
        phoneNumberId: input.phoneNumberId.trim() || null,
        wabaId: input.wabaId.trim() || null,
        graphApiVersion: safeVersion,
        encryptedAccessToken,
        encryptedAppSecret,
        encryptedWebhookVerifyToken,
        updatedAtMs: now,
        updatedBy: actorId,
      },
    });
    return getWhatsappSettingsPublic(restaurantId);
  }

  const db = ensureSqliteCrmSchema();
  const existing = db.prepare('SELECT * FROM crm_whatsapp_settings WHERE restaurant_id = ?').get(restaurantId) as Record<string, unknown> | undefined;
  const encryptedAccessToken = input.clearAccessToken
    ? null
    : input.accessToken?.trim()
      ? encryptSecret(input.accessToken.trim())
      : existing?.encrypted_access_token ? String(existing.encrypted_access_token) : null;
  const encryptedAppSecret = input.clearAppSecret
    ? null
    : input.appSecret?.trim()
      ? encryptSecret(input.appSecret.trim())
      : existing?.encrypted_app_secret ? String(existing.encrypted_app_secret) : null;
  const encryptedWebhookVerifyToken = input.clearWebhookVerifyToken
    ? null
    : input.webhookVerifyToken?.trim()
      ? encryptSecret(input.webhookVerifyToken.trim())
      : existing?.encrypted_webhook_verify_token ? String(existing.encrypted_webhook_verify_token) : null;

  db.prepare(`
    INSERT INTO crm_whatsapp_settings (
      restaurant_id, enabled, phone_number_id, waba_id, graph_api_version,
      encrypted_access_token, encrypted_app_secret, encrypted_webhook_verify_token,
      updated_at_ms, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(restaurant_id) DO UPDATE SET
      enabled = excluded.enabled,
      phone_number_id = excluded.phone_number_id,
      waba_id = excluded.waba_id,
      graph_api_version = excluded.graph_api_version,
      encrypted_access_token = excluded.encrypted_access_token,
      encrypted_app_secret = excluded.encrypted_app_secret,
      encrypted_webhook_verify_token = excluded.encrypted_webhook_verify_token,
      updated_at_ms = excluded.updated_at_ms,
      updated_by = excluded.updated_by
  `).run(
    restaurantId,
    input.enabled ? 1 : 0,
    input.phoneNumberId.trim() || null,
    input.wabaId.trim() || null,
    safeVersion,
    encryptedAccessToken,
    encryptedAppSecret,
    encryptedWebhookVerifyToken,
    now,
    actorId,
  );
  return getWhatsappSettingsPublic(restaurantId);
}

export async function updateWhatsappHealth(restaurantId: string, status: string): Promise<void> {
  const now = Date.now();
  const pgDb = await ensurePgReady();
  if (pgDb) {
    await pgDb.update(whatsappSettings).set({ lastHealthStatus: status, lastHealthCheckedAtMs: now }).where(eq(whatsappSettings.restaurantId, restaurantId));
    return;
  }
  const db = ensureSqliteCrmSchema();
  db.prepare('UPDATE crm_whatsapp_settings SET last_health_status = ?, last_health_checked_at_ms = ? WHERE restaurant_id = ?').run(status, now, restaurantId);
}

export async function listTemplates(restaurantId: string): Promise<WhatsappTemplateRecord[]> {
  await ensureTenantCrmDefaults(restaurantId);
  const pgDb = await ensurePgReady();
  if (pgDb) {
    const rows = await pgDb.select().from(whatsappTemplates).where(eq(whatsappTemplates.restaurantId, restaurantId));
    return rows.map((r) => ({
      id: r.id,
      restaurantId: r.restaurantId,
      templateName: r.templateName,
      language: r.language,
      category: (r.category as WhatsappTemplateRecord['category']) || 'UTILITY',
      eventKey: r.eventKey,
      bodyPreview: r.bodyPreview,
      variables: (r.variablesJson as string[]) || [],
      approvalStatus: (r.approvalStatus as WhatsappTemplateRecord['approvalStatus']) || 'pending',
      active: Boolean(r.active),
      updatedAtMs: r.updatedAtMs,
    }));
  }
  const db = ensureSqliteCrmSchema();
  return (db.prepare('SELECT * FROM crm_whatsapp_templates WHERE restaurant_id = ? ORDER BY category, template_name').all(restaurantId) as any[]).map((r) => ({
    id: r.id,
    restaurantId: r.restaurant_id,
    templateName: r.template_name,
    language: r.language,
    category: r.category,
    eventKey: r.event_key || null,
    bodyPreview: r.body_preview,
    variables: JSON.parse(String(r.variables_json || '[]')),
    approvalStatus: r.approval_status,
    active: Boolean(r.active),
    updatedAtMs: Number(r.updated_at_ms),
  }));
}

export async function upsertTemplate(
  restaurantId: string,
  input: Omit<WhatsappTemplateRecord, 'id' | 'restaurantId' | 'updatedAtMs'> & { id?: string },
): Promise<WhatsappTemplateRecord> {
  const now = Date.now();
  const id = input.id || `tpl-${crypto.randomBytes(6).toString('hex')}`;
  const cleanName = input.templateName.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
  const pgDb = await ensurePgReady();
  if (pgDb) {
    await pgDb.insert(whatsappTemplates).values({
      id,
      restaurantId,
      templateName: cleanName,
      language: input.language || 'en',
      category: input.category,
      eventKey: input.eventKey || null,
      bodyPreview: input.bodyPreview,
      variablesJson: input.variables || [],
      approvalStatus: input.approvalStatus,
      active: input.active,
      updatedAtMs: now,
    }).onConflictDoUpdate({
      target: whatsappTemplates.id,
      set: {
        templateName: cleanName,
        language: input.language || 'en',
        category: input.category,
        eventKey: input.eventKey || null,
        bodyPreview: input.bodyPreview,
        variablesJson: input.variables || [],
        approvalStatus: input.approvalStatus,
        active: input.active,
        updatedAtMs: now,
      },
    });
    return { ...input, id, restaurantId, templateName: cleanName, updatedAtMs: now };
  }
  const db = ensureSqliteCrmSchema();
  db.prepare(`
    INSERT INTO crm_whatsapp_templates (
      id, restaurant_id, template_name, language, category, event_key, body_preview,
      variables_json, approval_status, active, updated_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      template_name = excluded.template_name,
      language = excluded.language,
      category = excluded.category,
      event_key = excluded.event_key,
      body_preview = excluded.body_preview,
      variables_json = excluded.variables_json,
      approval_status = excluded.approval_status,
      active = excluded.active,
      updated_at_ms = excluded.updated_at_ms
  `).run(
    id,
    restaurantId,
    cleanName,
    input.language || 'en',
    input.category,
    input.eventKey || null,
    input.bodyPreview,
    JSON.stringify(input.variables || []),
    input.approvalStatus,
    input.active ? 1 : 0,
    now,
  );
  return { ...input, id, restaurantId, templateName: cleanName, updatedAtMs: now };
}

export async function listAutomationRules(restaurantId: string): Promise<WhatsappAutomationRuleRecord[]> {
  await ensureTenantCrmDefaults(restaurantId);
  const pgDb = await ensurePgReady();
  if (pgDb) {
    const rows = await pgDb.select().from(whatsappAutomationRules).where(eq(whatsappAutomationRules.restaurantId, restaurantId));
    return rows.map((r) => ({ ...r, config: (r.configJson as Record<string, unknown>) || {} }));
  }
  const db = ensureSqliteCrmSchema();
  return (db.prepare('SELECT * FROM crm_whatsapp_automation_rules WHERE restaurant_id = ? ORDER BY rule_key').all(restaurantId) as any[]).map((r) => ({
    id: r.id,
    restaurantId: r.restaurant_id,
    ruleKey: r.rule_key,
    title: r.title,
    enabled: Boolean(r.enabled),
    templateId: r.template_id || null,
    cooldownHours: Number(r.cooldown_hours),
    maxPerCustomerPer30d: Number(r.max_per_customer_per_30d),
    config: JSON.parse(String(r.config_json || '{}')),
    lastRunAtMs: r.last_run_at_ms ? Number(r.last_run_at_ms) : null,
    updatedAtMs: Number(r.updated_at_ms),
  }));
}

export async function updateAutomationRule(
  restaurantId: string,
  ruleId: string,
  patch: { enabled?: boolean; templateId?: string | null; cooldownHours?: number; maxPerCustomerPer30d?: number },
): Promise<boolean> {
  const now = Date.now();
  const pgDb = await ensurePgReady();
  if (pgDb) {
    await pgDb.update(whatsappAutomationRules).set({
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.templateId !== undefined ? { templateId: patch.templateId } : {}),
      ...(patch.cooldownHours !== undefined ? { cooldownHours: patch.cooldownHours } : {}),
      ...(patch.maxPerCustomerPer30d !== undefined ? { maxPerCustomerPer30d: patch.maxPerCustomerPer30d } : {}),
      updatedAtMs: now,
    }).where(and(eq(whatsappAutomationRules.restaurantId, restaurantId), eq(whatsappAutomationRules.id, ruleId)));
    return true;
  }
  const db = ensureSqliteCrmSchema();
  const existing = db.prepare('SELECT * FROM crm_whatsapp_automation_rules WHERE restaurant_id = ? AND id = ?').get(restaurantId, ruleId) as any;
  if (!existing) return false;
  db.prepare(`
    UPDATE crm_whatsapp_automation_rules
    SET enabled = ?, template_id = ?, cooldown_hours = ?, max_per_customer_per_30d = ?, updated_at_ms = ?
    WHERE restaurant_id = ? AND id = ?
  `).run(
    patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled,
    patch.templateId !== undefined ? patch.templateId : existing.template_id,
    patch.cooldownHours ?? existing.cooldown_hours,
    patch.maxPerCustomerPer30d ?? existing.max_per_customer_per_30d,
    now,
    restaurantId,
    ruleId,
  );
  return true;
}

export async function estimateCampaignAudience(
  restaurantId: string,
  filter: WhatsappCampaignRecord['segmentFilter'],
): Promise<CrmCustomer[]> {
  const { customers: all } = await listCrmCustomers({ restaurantId, marketingConsent: 'granted', page: 1, pageSize: 5000 });
  const now = Date.now();
  return all.filter((c) => {
    if (!c.marketingConsent || c.suppressed || !c.whatsappE164) return false;
    if (filter.segments && filter.segments.length > 0 && !filter.segments.includes('All') && !filter.segments.includes(c.segment)) {
      return false;
    }
    if (filter.minSpend !== undefined && c.totalSpending < filter.minSpend) return false;
    if (filter.minOrders !== undefined && c.totalOrders < filter.minOrders) return false;
    if (filter.inactiveDays !== undefined && c.lastOrderAtMs) {
      const days = (now - c.lastOrderAtMs) / 86_400_000;
      if (days < filter.inactiveDays) return false;
    }
    return true;
  });
}

export async function listCampaigns(restaurantId: string): Promise<WhatsappCampaignRecord[]> {
  const pgDb = await ensurePgReady();
  if (pgDb) {
    const rows = await pgDb.select().from(whatsappCampaigns).where(eq(whatsappCampaigns.restaurantId, restaurantId)).orderBy(desc(whatsappCampaigns.createdAtMs));
    return rows.map((r) => ({ ...r, segmentFilter: (r.segmentFilterJson as WhatsappCampaignRecord['segmentFilter']) || {} }));
  }
  const db = ensureSqliteCrmSchema();
  return (db.prepare('SELECT * FROM crm_whatsapp_campaigns WHERE restaurant_id = ? ORDER BY created_at_ms DESC').all(restaurantId) as any[]).map((r) => ({
    id: r.id,
    restaurantId: r.restaurant_id,
    name: r.name,
    campaignType: r.campaign_type,
    templateId: r.template_id || null,
    segmentFilter: JSON.parse(String(r.segment_filter_json || '{}')),
    scheduledForMs: r.scheduled_for_ms ? Number(r.scheduled_for_ms) : null,
    status: r.status,
    estimatedAudience: Number(r.estimated_audience || 0),
    sentCount: Number(r.sent_count || 0),
    deliveredCount: Number(r.delivered_count || 0),
    readCount: Number(r.read_count || 0),
    failedCount: Number(r.failed_count || 0),
    convertedOrders: Number(r.converted_orders || 0),
    attributedRevenue: Number(r.attributed_revenue || 0),
    createdBy: r.created_by || null,
    approvedBy: r.approved_by || null,
    createdAtMs: Number(r.created_at_ms),
    launchedAtMs: r.launched_at_ms ? Number(r.launched_at_ms) : null,
  }));
}

export async function createCampaign(
  restaurantId: string,
  input: {
    name: string;
    campaignType: string;
    templateId: string | null;
    segmentFilter: WhatsappCampaignRecord['segmentFilter'];
    scheduledForMs?: number | null;
    createdBy: string;
  },
): Promise<WhatsappCampaignRecord> {
  const audience = await estimateCampaignAudience(restaurantId, input.segmentFilter);
  const now = Date.now();
  const id = `cmp-${crypto.randomBytes(6).toString('hex')}`;
  const status = input.scheduledForMs && input.scheduledForMs > now ? 'scheduled' : 'draft';
  const rec: WhatsappCampaignRecord = {
    id,
    restaurantId,
    name: input.name.trim(),
    campaignType: input.campaignType,
    templateId: input.templateId,
    segmentFilter: input.segmentFilter,
    scheduledForMs: input.scheduledForMs ?? null,
    status,
    estimatedAudience: audience.length,
    sentCount: 0,
    deliveredCount: 0,
    readCount: 0,
    failedCount: 0,
    convertedOrders: 0,
    attributedRevenue: 0,
    createdBy: input.createdBy,
    approvedBy: null,
    createdAtMs: now,
    launchedAtMs: null,
  };

  const pgDb = await ensurePgReady();
  if (pgDb) {
    await pgDb.insert(whatsappCampaigns).values({
      id: rec.id,
      restaurantId,
      name: rec.name,
      campaignType: rec.campaignType,
      templateId: rec.templateId,
      segmentFilterJson: rec.segmentFilter,
      scheduledForMs: rec.scheduledForMs,
      status: rec.status,
      estimatedAudience: rec.estimatedAudience,
      createdBy: rec.createdBy,
      createdAtMs: now,
    });
    return rec;
  }
  const db = ensureSqliteCrmSchema();
  db.prepare(`
    INSERT INTO crm_whatsapp_campaigns (
      id, restaurant_id, name, campaign_type, template_id, segment_filter_json,
      scheduled_for_ms, status, estimated_audience, created_by, created_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    rec.id,
    restaurantId,
    rec.name,
    rec.campaignType,
    rec.templateId,
    JSON.stringify(rec.segmentFilter),
    rec.scheduledForMs,
    rec.status,
    rec.estimatedAudience,
    rec.createdBy,
    now,
  );
  return rec;
}

export async function updateCampaignMetrics(
  restaurantId: string,
  campaignId: string,
  patch: { status?: string; sentCount?: number; failedCount?: number; approvedBy?: string; launchedAtMs?: number },
): Promise<void> {
  const pgDb = await ensurePgReady();
  if (pgDb) {
    await pgDb.update(whatsappCampaigns).set({
      ...(patch.status ? { status: patch.status } : {}),
      ...(patch.sentCount !== undefined ? { sentCount: patch.sentCount } : {}),
      ...(patch.failedCount !== undefined ? { failedCount: patch.failedCount } : {}),
      ...(patch.approvedBy ? { approvedBy: patch.approvedBy } : {}),
      ...(patch.launchedAtMs ? { launchedAtMs: patch.launchedAtMs } : {}),
    }).where(and(eq(whatsappCampaigns.restaurantId, restaurantId), eq(whatsappCampaigns.id, campaignId)));
    return;
  }
  const db = ensureSqliteCrmSchema();
  const row = db.prepare('SELECT * FROM crm_whatsapp_campaigns WHERE restaurant_id = ? AND id = ?').get(restaurantId, campaignId) as any;
  if (!row) return;
  db.prepare(`
    UPDATE crm_whatsapp_campaigns
    SET status = ?, sent_count = ?, failed_count = ?, approved_by = ?, launched_at_ms = ?
    WHERE restaurant_id = ? AND id = ?
  `).run(
    patch.status ?? row.status,
    patch.sentCount ?? row.sent_count,
    patch.failedCount ?? row.failed_count,
    patch.approvedBy ?? row.approved_by,
    patch.launchedAtMs ?? row.launched_at_ms,
    restaurantId,
    campaignId,
  );
}

export async function recordCampaignRecipient(params: {
  restaurantId: string;
  campaignId: string;
  customerId: string;
  whatsappE164: string;
  status: string;
  providerMessageId?: string | null;
  errorMessage?: string | null;
}): Promise<void> {
  const now = Date.now();
  const id = `rcp-${crypto.randomBytes(6).toString('hex')}`;
  const pgDb = await ensurePgReady();
  if (pgDb) {
    await pgDb.insert(whatsappCampaignRecipients).values({
      id,
      restaurantId: params.restaurantId,
      campaignId: params.campaignId,
      customerId: params.customerId,
      whatsappE164: params.whatsappE164,
      status: params.status,
      providerMessageId: params.providerMessageId ?? null,
      errorMessage: params.errorMessage ?? null,
      sentAtMs: params.status === 'sent' ? now : null,
    }).onConflictDoNothing();
    return;
  }
  const db = ensureSqliteCrmSchema();
  db.prepare(`
    INSERT OR IGNORE INTO crm_whatsapp_campaign_recipients (
      id, restaurant_id, campaign_id, customer_id, whatsapp_e164, status,
      provider_message_id, error_message, sent_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    params.restaurantId,
    params.campaignId,
    params.customerId,
    params.whatsappE164,
    params.status,
    params.providerMessageId ?? null,
    params.errorMessage ?? null,
    params.status === 'sent' ? now : null,
  );
}

export async function upsertMessageLog(params: {
  restaurantId: string;
  customerId?: string | null;
  orderId?: string | null;
  campaignId?: string | null;
  direction?: 'outbound' | 'inbound';
  messageCategory: 'transactional' | 'marketing';
  eventKey?: string | null;
  templateName?: string | null;
  toE164: string;
  providerMessageId?: string | null;
  status: string;
  attemptCount?: number;
  idempotencyKey: string;
  errorSummary?: string | null;
}): Promise<boolean> {
  const now = Date.now();
  const id = `wmsg-${crypto.randomBytes(6).toString('hex')}`;
  const pgDb = await ensurePgReady();
  if (pgDb) {
    const existing = await pgDb.select({ id: whatsappMessageLogs.id }).from(whatsappMessageLogs).where(
      and(eq(whatsappMessageLogs.restaurantId, params.restaurantId), eq(whatsappMessageLogs.idempotencyKey, params.idempotencyKey)),
    ).limit(1);
    if (existing.length > 0) {
      await pgDb.update(whatsappMessageLogs).set({
        status: params.status,
        providerMessageId: params.providerMessageId ?? undefined,
        attemptCount: params.attemptCount ?? undefined,
        errorSummary: params.errorSummary ?? null,
        updatedAtMs: now,
      }).where(eq(whatsappMessageLogs.id, existing[0].id));
      return false;
    }
    await pgDb.insert(whatsappMessageLogs).values({
      id,
      restaurantId: params.restaurantId,
      customerId: params.customerId ?? null,
      orderId: params.orderId ?? null,
      campaignId: params.campaignId ?? null,
      direction: params.direction || 'outbound',
      messageCategory: params.messageCategory,
      eventKey: params.eventKey ?? null,
      templateName: params.templateName ?? null,
      toE164: params.toE164,
      providerMessageId: params.providerMessageId ?? null,
      status: params.status,
      attemptCount: params.attemptCount ?? 1,
      idempotencyKey: params.idempotencyKey,
      errorSummary: params.errorSummary ?? null,
      createdAtMs: now,
      updatedAtMs: now,
    });
    return true;
  }

  const db = ensureSqliteCrmSchema();
  const existing = db.prepare('SELECT id FROM crm_whatsapp_message_logs WHERE restaurant_id = ? AND idempotency_key = ?').get(params.restaurantId, params.idempotencyKey) as { id: string } | undefined;
  if (existing) {
    db.prepare(`
      UPDATE crm_whatsapp_message_logs
      SET status = ?, provider_message_id = COALESCE(?, provider_message_id), attempt_count = COALESCE(?, attempt_count), error_summary = ?, updated_at_ms = ?
      WHERE id = ?
    `).run(params.status, params.providerMessageId ?? null, params.attemptCount ?? null, params.errorSummary ?? null, now, existing.id);
    return false;
  }
  db.prepare(`
    INSERT INTO crm_whatsapp_message_logs (
      id, restaurant_id, customer_id, order_id, campaign_id, direction, message_category,
      event_key, template_name, to_e164, provider_message_id, status, attempt_count,
      idempotency_key, error_summary, created_at_ms, updated_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    params.restaurantId,
    params.customerId ?? null,
    params.orderId ?? null,
    params.campaignId ?? null,
    params.direction || 'outbound',
    params.messageCategory,
    params.eventKey ?? null,
    params.templateName ?? null,
    params.toE164,
    params.providerMessageId ?? null,
    params.status,
    params.attemptCount ?? 1,
    params.idempotencyKey,
    params.errorSummary ?? null,
    now,
    now,
  );
  return true;
}

export async function updateMessageStatusByProviderId(providerMessageId: string, status: string, errorSummary?: string | null): Promise<void> {
  const now = Date.now();
  const pgDb = await ensurePgReady();
  if (pgDb) {
    await pgDb.update(whatsappMessageLogs).set({
      status,
      errorSummary: errorSummary ?? null,
      updatedAtMs: now,
    }).where(eq(whatsappMessageLogs.providerMessageId, providerMessageId));

    const rcpRows = await pgDb.select().from(whatsappCampaignRecipients).where(eq(whatsappCampaignRecipients.providerMessageId, providerMessageId)).limit(1);
    if (rcpRows[0]) {
      await pgDb.update(whatsappCampaignRecipients).set({
        status,
        errorMessage: errorSummary ?? null,
        ...(status === 'delivered' ? { deliveredAtMs: now } : {}),
      }).where(eq(whatsappCampaignRecipients.id, rcpRows[0].id));
      if (status === 'delivered') {
        await pgDb.update(whatsappCampaigns).set({ deliveredCount: sql`${whatsappCampaigns.deliveredCount} + 1` }).where(eq(whatsappCampaigns.id, rcpRows[0].campaignId));
      } else if (status === 'read') {
        await pgDb.update(whatsappCampaigns).set({ readCount: sql`${whatsappCampaigns.readCount} + 1` }).where(eq(whatsappCampaigns.id, rcpRows[0].campaignId));
      } else if (status === 'failed') {
        await pgDb.update(whatsappCampaigns).set({ failedCount: sql`${whatsappCampaigns.failedCount} + 1` }).where(eq(whatsappCampaigns.id, rcpRows[0].campaignId));
      }
    }
    return;
  }

  const db = ensureSqliteCrmSchema();
  db.prepare('UPDATE crm_whatsapp_message_logs SET status = ?, error_summary = ?, updated_at_ms = ? WHERE provider_message_id = ?').run(
    status,
    errorSummary ?? null,
    now,
    providerMessageId,
  );
  const rcp = db.prepare('SELECT id, campaign_id FROM crm_whatsapp_campaign_recipients WHERE provider_message_id = ?').get(providerMessageId) as { id: string; campaign_id: string } | undefined;
  if (rcp) {
    db.prepare('UPDATE crm_whatsapp_campaign_recipients SET status = ?, error_message = ?, delivered_at_ms = CASE WHEN ? = \'delivered\' THEN ? ELSE delivered_at_ms END WHERE id = ?').run(
      status,
      errorSummary ?? null,
      status,
      now,
      rcp.id,
    );
    if (status === 'delivered') db.prepare('UPDATE crm_whatsapp_campaigns SET delivered_count = delivered_count + 1 WHERE id = ?').run(rcp.campaign_id);
    if (status === 'read') db.prepare('UPDATE crm_whatsapp_campaigns SET read_count = read_count + 1 WHERE id = ?').run(rcp.campaign_id);
    if (status === 'failed') db.prepare('UPDATE crm_whatsapp_campaigns SET failed_count = failed_count + 1 WHERE id = ?').run(rcp.campaign_id);
  }
}

export async function hasMessageBeenSent(restaurantId: string, idempotencyKey: string): Promise<boolean> {
  const pgDb = await ensurePgReady();
  if (pgDb) {
    const rows = await pgDb.select({ status: whatsappMessageLogs.status }).from(whatsappMessageLogs).where(
      and(eq(whatsappMessageLogs.restaurantId, restaurantId), eq(whatsappMessageLogs.idempotencyKey, idempotencyKey)),
    ).limit(1);
    return rows.length > 0 && ['sent', 'delivered', 'read'].includes(rows[0].status);
  }
  const db = ensureSqliteCrmSchema();
  const row = db.prepare('SELECT status FROM crm_whatsapp_message_logs WHERE restaurant_id = ? AND idempotency_key = ?').get(restaurantId, idempotencyKey) as { status: string } | undefined;
  return Boolean(row && ['sent', 'delivered', 'read'].includes(row.status));
}

function mapSqliteMsgLog(r: any): WhatsappMessageLogRecord {
  return {
    id: r.id,
    restaurantId: r.restaurant_id,
    customerId: r.customer_id || null,
    orderId: r.order_id || null,
    campaignId: r.campaign_id || null,
    direction: r.direction,
    messageCategory: r.message_category,
    eventKey: r.event_key || null,
    templateName: r.template_name || null,
    toE164: r.to_e164,
    providerMessageId: r.provider_message_id || null,
    status: r.status,
    attemptCount: Number(r.attempt_count || 0),
    idempotencyKey: r.idempotency_key,
    errorSummary: r.error_summary || null,
    createdAtMs: Number(r.created_at_ms),
    updatedAtMs: Number(r.updated_at_ms),
  };
}

export async function listMessageLogs(restaurantId: string, limit = 100): Promise<WhatsappMessageLogRecord[]> {
  const pgDb = await ensurePgReady();
  if (pgDb) {
    return pgDb.select().from(whatsappMessageLogs)
      .where(eq(whatsappMessageLogs.restaurantId, restaurantId))
      .orderBy(desc(whatsappMessageLogs.createdAtMs))
      .limit(limit);
  }
  const db = ensureSqliteCrmSchema();
  return (db.prepare('SELECT * FROM crm_whatsapp_message_logs WHERE restaurant_id = ? ORDER BY created_at_ms DESC LIMIT ?').all(restaurantId, limit) as any[]).map(mapSqliteMsgLog);
}

export async function listRecentConsents(restaurantId: string, limit = 100): Promise<ConsentEventRecord[]> {
  const pgDb = await ensurePgReady();
  if (pgDb) {
    const rows = await pgDb.select().from(customerConsents)
      .where(eq(customerConsents.restaurantId, restaurantId))
      .orderBy(desc(customerConsents.createdAtMs))
      .limit(limit);
    return rows.map((r) => ({
      ...r,
      consentType: r.consentType === 'marketing' ? 'marketing' : 'transactional',
      status: r.status === 'withdrawn' ? 'withdrawn' : 'granted',
    }));
  }
  const db = ensureSqliteCrmSchema();
  return (db.prepare('SELECT * FROM crm_customer_consents WHERE restaurant_id = ? ORDER BY created_at_ms DESC LIMIT ?').all(restaurantId, limit) as any[]).map((r) => ({
    id: r.id,
    restaurantId: r.restaurant_id,
    customerId: r.customer_id,
    consentType: r.consent_type === 'marketing' ? 'marketing' : 'transactional',
    status: r.status === 'withdrawn' ? 'withdrawn' : 'granted',
    consentVersion: r.consent_version,
    consentSource: r.consent_source,
    consentTextSnapshot: r.consent_text_snapshot || null,
    phoneE164: r.phone_e164,
    createdAtMs: Number(r.created_at_ms),
  }));
}

export async function getCrmDashboardSummary(restaurantId: string) {
  await ensureTenantCrmDefaults(restaurantId);
  const [{ customers: allCustomers }, logs, campaigns, templates, rules, suppression] = await Promise.all([
    listCrmCustomers({ restaurantId, page: 1, pageSize: 5000 }),
    listMessageLogs(restaurantId, 500),
    listCampaigns(restaurantId),
    listTemplates(restaurantId),
    listAutomationRules(restaurantId),
    listSuppressionList(restaurantId),
  ]);

  const monthAgo = Date.now() - 30 * 86_400_000;
  const totalCustomers = allCustomers.length;
  const totalWhatsappNumbers = allCustomers.filter((c) => Boolean(c.whatsappE164)).length;
  const marketingOptIn = allCustomers.filter((c) => c.marketingConsent && !c.suppressed).length;
  const marketingOptOut = totalCustomers - marketingOptIn;
  const newThisMonth = allCustomers.filter((c) => c.createdAtMs >= monthAgo).length;
  const repeatCustomers = allCustomers.filter((c) => c.totalOrders >= 2).length;
  const totalOrders = allCustomers.reduce((s, c) => s + c.totalOrders, 0);
  const totalRevenue = Math.round(allCustomers.reduce((s, c) => s + c.totalSpending, 0) * 100) / 100;
  const totalLoyaltyPoints = allCustomers.reduce((s, c) => s + c.loyaltyPoints, 0);

  const outboundLogs = logs.filter((l) => l.direction === 'outbound');
  const messagesSent = outboundLogs.filter((l) => ['sent', 'delivered', 'read'].includes(l.status)).length;
  const messagesDelivered = outboundLogs.filter((l) => ['delivered', 'read'].includes(l.status)).length;
  const messagesFailed = outboundLogs.filter((l) => l.status === 'failed').length;
  const campaignConversions = campaigns.reduce((s, c) => s + c.convertedOrders, 0);

  const segmentCounts: Record<string, number> = {
    VIP: 0,
    'High-Spending': 0,
    Regular: 0,
    'At-Risk': 0,
    Inactive: 0,
    New: 0,
  };
  for (const c of allCustomers) {
    segmentCounts[c.segment] = (segmentCounts[c.segment] || 0) + 1;
  }

  const pgDb = await ensurePgReady();
  return {
    engine: pgDb ? 'postgresql' : 'sqlite_fallback',
    totalCustomers,
    totalWhatsappNumbers,
    marketingOptIn,
    marketingOptOut,
    newThisMonth,
    repeatCustomers,
    totalOrders,
    totalRevenue,
    totalLoyaltyPoints,
    messagesSent,
    messagesDelivered,
    messagesFailed,
    campaignConversions,
    suppressionCount: suppression.length,
    activeRulesCount: rules.filter((r) => r.enabled).length,
    totalRulesCount: rules.length,
    approvedTemplatesCount: templates.filter((t) => t.approvalStatus === 'approved').length,
    segmentCounts,
  };
}

function hashSelfServiceToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function maskPhone(phoneE164: string): string {
  const digits = phoneE164.replace(/\D/g, '');
  if (digits.length < 4) return '****';
  return `+${digits.slice(0, 2)}•••••${digits.slice(-4)}`;
}

export async function createCustomerPreferenceToken(
  restaurantId: string,
  customerId: string,
): Promise<string> {
  const rawToken = crypto.randomBytes(24).toString('base64url');
  const tokenHash = hashSelfServiceToken(rawToken);
  const now = Date.now();
  const expiresAtMs = now + 90 * 86_400_000;
  const id = `cst-${crypto.randomBytes(6).toString('hex')}`;
  const pgDb = await ensurePgReady();
  if (pgDb) {
    await pgDb.insert(customerSelfServiceTokens).values({
      id,
      restaurantId,
      customerId,
      tokenHash,
      expiresAtMs,
      revokedAtMs: null,
      createdAtMs: now,
    });
  } else {
    const db = ensureSqliteCrmSchema();
    db.prepare(`
      INSERT INTO crm_customer_self_service_tokens (
        id, restaurant_id, customer_id, token_hash, expires_at_ms, revoked_at_ms, created_at_ms
      ) VALUES (?, ?, ?, ?, ?, NULL, ?)
    `).run(id, restaurantId, customerId, tokenHash, expiresAtMs, now);
  }
  return rawToken;
}

async function resolveSelfServiceToken(rawToken: string): Promise<{
  restaurantId: string;
  customerId: string;
} | null> {
  const trimmed = rawToken.trim();
  if (trimmed.length < 16 || trimmed.length > 128) return null;
  const tokenHash = hashSelfServiceToken(trimmed);
  const now = Date.now();
  const pgDb = await ensurePgReady();
  if (pgDb) {
    const row = (await pgDb
      .select()
      .from(customerSelfServiceTokens)
      .where(eq(customerSelfServiceTokens.tokenHash, tokenHash))
      .limit(1))[0];
    if (!row || row.revokedAtMs || row.expiresAtMs < now) return null;
    return { restaurantId: row.restaurantId, customerId: row.customerId };
  }
  const db = ensureSqliteCrmSchema();
  const row = db
    .prepare('SELECT restaurant_id, customer_id, expires_at_ms, revoked_at_ms FROM crm_customer_self_service_tokens WHERE token_hash = ? LIMIT 1')
    .get(tokenHash) as { restaurant_id: string; customer_id: string; expires_at_ms: number; revoked_at_ms: number | null } | undefined;
  if (!row || row.revoked_at_ms || Number(row.expires_at_ms) < now) return null;
  return { restaurantId: row.restaurant_id, customerId: row.customer_id };
}

export async function getCustomerPreferenceByToken(rawToken: string): Promise<{
  maskedPhone: string;
  transactionalConsent: boolean;
  marketingConsent: boolean;
  suppressed: boolean;
} | null> {
  const resolved = await resolveSelfServiceToken(rawToken);
  if (!resolved) return null;
  const profile = await getCustomerProfile(resolved.restaurantId, resolved.customerId);
  if (!profile) return null;
  const phone = profile.customer.whatsappE164 || profile.customer.mobileE164;
  return {
    maskedPhone: maskPhone(phone),
    transactionalConsent: profile.customer.transactionalConsent,
    marketingConsent: profile.customer.marketingConsent,
    suppressed: profile.customer.suppressed,
  };
}

export async function updateCustomerPreferenceByToken(
  rawToken: string,
  updates: { marketingConsent?: boolean; transactionalConsent?: boolean },
): Promise<{
  maskedPhone: string;
  transactionalConsent: boolean;
  marketingConsent: boolean;
  suppressed: boolean;
} | null> {
  const resolved = await resolveSelfServiceToken(rawToken);
  if (!resolved) return null;
  if (typeof updates.marketingConsent === 'boolean') {
    await updateCustomerConsent({
      restaurantId: resolved.restaurantId,
      customerId: resolved.customerId,
      consentType: 'marketing',
      status: updates.marketingConsent ? 'granted' : 'withdrawn',
      source: 'customer_self_service',
    });
  }
  if (typeof updates.transactionalConsent === 'boolean') {
    await updateCustomerConsent({
      restaurantId: resolved.restaurantId,
      customerId: resolved.customerId,
      consentType: 'transactional',
      status: updates.transactionalConsent ? 'granted' : 'withdrawn',
      source: 'customer_self_service',
    });
  }
  return getCustomerPreferenceByToken(rawToken);
}

export async function previewLoyaltyRedemption(
  restaurantId: string,
  phoneRaw: string,
  countryCode: string,
  subtotal: number,
): Promise<{
  enabled: boolean;
  availablePoints: number;
  minRedeemPoints: number;
  redeemPointsUnit: number;
  redeemDiscountAmount: number;
  maxRedeemablePoints: number;
  maxDiscountAmount: number;
}> {
  await ensureTenantCrmDefaults(restaurantId);
  const settings = await getLoyaltySettings(restaurantId);
  const base = {
    enabled: settings.enabled,
    availablePoints: 0,
    minRedeemPoints: settings.minRedeemPoints,
    redeemPointsUnit: settings.redeemPointsUnit,
    redeemDiscountAmount: settings.redeemDiscountAmount,
    maxRedeemablePoints: 0,
    maxDiscountAmount: 0,
  };
  if (!settings.enabled) return base;
  const mobileE164 = normalizeE164(phoneRaw, countryCode || '+91');
  if (mobileE164.length < 8) return base;
  const customerId = makeCustomerId(restaurantId, mobileE164);

  let availablePoints = 0;
  const pgDb = await ensurePgReady();
  if (pgDb) {
    const acct = (await pgDb
      .select({ pointsBalance: loyaltyAccounts.pointsBalance })
      .from(loyaltyAccounts)
      .where(and(eq(loyaltyAccounts.restaurantId, restaurantId), eq(loyaltyAccounts.customerId, customerId)))
      .limit(1))[0];
    availablePoints = acct?.pointsBalance || 0;
  } else {
    const db = ensureSqliteCrmSchema();
    const row = db
      .prepare('SELECT points_balance FROM crm_loyalty_accounts WHERE restaurant_id = ? AND customer_id = ? LIMIT 1')
      .get(restaurantId, customerId) as { points_balance: number } | undefined;
    availablePoints = row ? Number(row.points_balance) : 0;
  }

  if (availablePoints < settings.minRedeemPoints) {
    return { ...base, availablePoints };
  }
  const unit = Math.max(1, settings.redeemPointsUnit);
  const maxUnitsByPoints = Math.floor(availablePoints / unit);
  const maxUnitsBySubtotal = Math.floor(Math.max(0, subtotal) / Math.max(0.01, settings.redeemDiscountAmount));
  const units = Math.max(0, Math.min(maxUnitsByPoints, maxUnitsBySubtotal));
  const maxRedeemablePoints = units * unit;
  const maxDiscountAmount = Math.round(units * settings.redeemDiscountAmount * 100) / 100;
  return {
    ...base,
    availablePoints,
    maxRedeemablePoints,
    maxDiscountAmount,
  };
}

export async function updateCustomerProfileFields(
  restaurantId: string,
  customerId: string,
  fields: { birthdayMmdd?: string | null; notes?: string | null },
): Promise<boolean> {
  const now = Date.now();
  const cleanBirthday =
    fields.birthdayMmdd === undefined
      ? undefined
      : fields.birthdayMmdd && /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(fields.birthdayMmdd.trim())
        ? fields.birthdayMmdd.trim()
        : null;
  const cleanNotes = fields.notes === undefined ? undefined : (fields.notes || '').trim().slice(0, 500) || null;

  const pgDb = await ensurePgReady();
  if (pgDb) {
    const patch: Record<string, unknown> = { updatedAtMs: now };
    if (cleanBirthday !== undefined) patch.birthdayMmdd = cleanBirthday;
    if (cleanNotes !== undefined) patch.notes = cleanNotes;
    await pgDb.update(customers).set(patch).where(
      and(eq(customers.restaurantId, restaurantId), eq(customers.id, customerId)),
    );
    return true;
  }
  const db = ensureSqliteCrmSchema();
  const existing = db
    .prepare('SELECT id FROM crm_customers WHERE restaurant_id = ? AND id = ? LIMIT 1')
    .get(restaurantId, customerId);
  if (!existing) return false;
  if (cleanBirthday !== undefined) {
    db.prepare('UPDATE crm_customers SET birthday_mmdd = ?, updated_at_ms = ? WHERE restaurant_id = ? AND id = ?')
      .run(cleanBirthday, now, restaurantId, customerId);
  }
  if (cleanNotes !== undefined) {
    db.prepare('UPDATE crm_customers SET notes = ?, updated_at_ms = ? WHERE restaurant_id = ? AND id = ?')
      .run(cleanNotes, now, restaurantId, customerId);
  }
  return true;
}

export async function listDueScheduledCampaigns(nowMs = Date.now()): Promise<WhatsappCampaignRecord[]> {
  const pgDb = await ensurePgReady();
  if (pgDb) {
    const rows = await pgDb
      .select()
      .from(whatsappCampaigns)
      .where(and(eq(whatsappCampaigns.status, 'scheduled')));
    return rows
      .filter((r) => r.scheduledForMs !== null && r.scheduledForMs <= nowMs)
      .map((r) => ({
        id: r.id,
        restaurantId: r.restaurantId,
        name: r.name,
        campaignType: r.campaignType,
        templateId: r.templateId,
        segmentFilter: (r.segmentFilterJson as Record<string, unknown>) || {},
        scheduledForMs: r.scheduledForMs,
        status: r.status,
        estimatedAudience: r.estimatedAudience,
        sentCount: r.sentCount,
        deliveredCount: r.deliveredCount,
        readCount: r.readCount,
        failedCount: r.failedCount,
        convertedOrders: r.convertedOrders,
        attributedRevenue: r.attributedRevenue,
        createdBy: r.createdBy,
        approvedBy: r.approvedBy,
        createdAtMs: r.createdAtMs,
        launchedAtMs: r.launchedAtMs,
      }));
  }
  const db = ensureSqliteCrmSchema();
  const rows = db
    .prepare("SELECT * FROM crm_whatsapp_campaigns WHERE status = 'scheduled' AND scheduled_for_ms IS NOT NULL AND scheduled_for_ms <= ?")
    .all(nowMs) as Record<string, unknown>[];
  return rows.map((r) => {
    let segmentFilter: Record<string, unknown> = {};
    try {
      segmentFilter = JSON.parse(String(r.segment_filter_json || '{}'));
    } catch {
      segmentFilter = {};
    }
    return {
      id: String(r.id),
      restaurantId: String(r.restaurant_id),
      name: String(r.name),
      campaignType: String(r.campaign_type),
      templateId: r.template_id ? String(r.template_id) : null,
      segmentFilter,
      scheduledForMs: r.scheduled_for_ms !== null ? Number(r.scheduled_for_ms) : null,
      status: String(r.status),
      estimatedAudience: Number(r.estimated_audience || 0),
      sentCount: Number(r.sent_count || 0),
      deliveredCount: Number(r.delivered_count || 0),
      readCount: Number(r.read_count || 0),
      failedCount: Number(r.failed_count || 0),
      convertedOrders: Number(r.converted_orders || 0),
      attributedRevenue: Number(r.attributed_revenue || 0),
      createdBy: r.created_by ? String(r.created_by) : null,
      approvedBy: r.approved_by ? String(r.approved_by) : null,
      createdAtMs: Number(r.created_at_ms),
      launchedAtMs: r.launched_at_ms !== null ? Number(r.launched_at_ms) : null,
    };
  });
}
