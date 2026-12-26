import {
  pgTable,
  text,
  integer,
  bigint,
  boolean,
  doublePrecision,
  jsonb,
  primaryKey,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';

// ---------- Core Multi-Tenant Store & RBAC ----------

export const kvCollections = pgTable(
  'kv_collections',
  {
    collection: text('collection').notNull(),
    docId: text('doc_id').notNull(),
    payloadJson: jsonb('payload_json').notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.collection, table.docId] }),
    index('idx_pg_kv_collection_updated').on(table.collection, table.updatedAt),
  ],
);

export const rbacState = pgTable('rbac_state', {
  key: text('key').primaryKey(),
  payloadJson: jsonb('payload_json').notNull(),
  updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
});

export const orders = pgTable(
  'orders',
  {
    id: text('id').primaryKey(),
    restaurantId: text('restaurant_id').notNull(),
    branchId: text('branch_id'),
    orderNumber: text('order_number').notNull(),
    tableId: text('table_id').notNull(),
    tableNumber: text('table_number').notNull(),
    customerId: text('customer_id').notNull(),
    customerName: text('customer_name').notNull(),
    customerPhone: text('customer_phone'),
    whatsappUpdatesConsent: boolean('whatsapp_updates_consent').notNull().default(false),
    whatsappConsentAt: text('whatsapp_consent_at'),
    status: text('status').notNull(),
    paymentStatus: text('payment_status').notNull().default('unpaid'),
    subtotal: doublePrecision('subtotal').notNull(),
    taxAmount: doublePrecision('tax_amount').notNull(),
    discountAmount: doublePrecision('discount_amount').notNull().default(0),
    totalAmount: doublePrecision('total_amount').notNull(),
    paidAmount: doublePrecision('paid_amount').notNull().default(0),
    source: text('source').notNull(),
    payloadJson: jsonb('payload_json').notNull(),
    createdAtMs: bigint('created_at_ms', { mode: 'number' }).notNull(),
    updatedAtMs: bigint('updated_at_ms', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('idx_pg_orders_tenant_created').on(table.restaurantId, table.createdAtMs),
    index('idx_pg_orders_tenant_status').on(table.restaurantId, table.status),
  ],
);

// ---------- Customer CRM, Consents & Loyalty ----------

export const customers = pgTable(
  'customers',
  {
    id: text('id').primaryKey(),
    restaurantId: text('restaurant_id').notNull(),
    customerName: text('customer_name').notNull(),
    countryCode: text('country_code').notNull().default('+91'),
    mobileRaw: text('mobile_raw').notNull(),
    mobileE164: text('mobile_e164').notNull(),
    whatsappRaw: text('whatsapp_raw'),
    whatsappE164: text('whatsapp_e164'),
    email: text('email'),
    birthdayMmdd: text('birthday_mmdd'),
    firstOrderAtMs: bigint('first_order_at_ms', { mode: 'number' }),
    lastOrderAtMs: bigint('last_order_at_ms', { mode: 'number' }),
    totalOrders: integer('total_orders').notNull().default(0),
    totalSpending: doublePrecision('total_spending').notNull().default(0),
    avgOrderValue: doublePrecision('avg_order_value').notNull().default(0),
    transactionalConsent: boolean('transactional_consent').notNull().default(false),
    marketingConsent: boolean('marketing_consent').notNull().default(false),
    consentVersion: text('consent_version'),
    consentSource: text('consent_source'),
    consentUpdatedAtMs: bigint('consent_updated_at_ms', { mode: 'number' }),
    status: text('status').notNull().default('active'),
    favoriteItemsJson: jsonb('favorite_items_json').$type<Array<{ name: string; count: number }>>().notNull().default([]),
    notes: text('notes'),
    createdAtMs: bigint('created_at_ms', { mode: 'number' }).notNull(),
    updatedAtMs: bigint('updated_at_ms', { mode: 'number' }).notNull(),
  },
  (table) => [
    uniqueIndex('uq_pg_customers_tenant_mobile').on(table.restaurantId, table.mobileE164),
    index('idx_pg_customers_tenant_whatsapp').on(table.restaurantId, table.whatsappE164),
    index('idx_pg_customers_tenant_last_order').on(table.restaurantId, table.lastOrderAtMs),
  ],
);

export const customerConsents = pgTable(
  'customer_consents',
  {
    id: text('id').primaryKey(),
    restaurantId: text('restaurant_id').notNull(),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    consentType: text('consent_type').notNull(), // 'transactional' | 'marketing'
    status: text('status').notNull(), // 'granted' | 'withdrawn'
    consentVersion: text('consent_version').notNull(),
    consentSource: text('consent_source').notNull(),
    consentTextSnapshot: text('consent_text_snapshot'),
    phoneE164: text('phone_e164').notNull(),
    createdAtMs: bigint('created_at_ms', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('idx_pg_consents_customer_created').on(
      table.restaurantId,
      table.customerId,
      table.createdAtMs,
    ),
  ],
);

export const customerOrderHistory = pgTable(
  'customer_order_history',
  {
    id: text('id').primaryKey(),
    restaurantId: text('restaurant_id').notNull(),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    orderId: text('order_id').notNull(),
    orderNumber: text('order_number').notNull(),
    branchId: text('branch_id'),
    orderStatus: text('order_status').notNull(),
    paymentStatus: text('payment_status').notNull(),
    subtotal: doublePrecision('subtotal').notNull(),
    discountAmount: doublePrecision('discount_amount').notNull().default(0),
    taxAmount: doublePrecision('tax_amount').notNull(),
    totalAmount: doublePrecision('total_amount').notNull(),
    itemsJson: jsonb('items_json').notNull(),
    campaignId: text('campaign_id'),
    attributionType: text('attribution_type').notNull().default('organic'),
    orderedAtMs: bigint('ordered_at_ms', { mode: 'number' }).notNull(),
    updatedAtMs: bigint('updated_at_ms', { mode: 'number' }).notNull(),
  },
  (table) => [
    uniqueIndex('uq_pg_coh_tenant_order').on(table.restaurantId, table.orderId),
    index('idx_pg_coh_customer_ordered').on(
      table.restaurantId,
      table.customerId,
      table.orderedAtMs,
    ),
  ],
);

export const loyaltySettings = pgTable('loyalty_settings', {
  restaurantId: text('restaurant_id').primaryKey(),
  enabled: boolean('enabled').notNull().default(true),
  spendUnitAmount: doublePrecision('spend_unit_amount').notNull().default(100),
  pointsPerUnit: integer('points_per_unit').notNull().default(5),
  redeemPointsUnit: integer('redeem_points_unit').notNull().default(100),
  redeemDiscountAmount: doublePrecision('redeem_discount_amount').notNull().default(20),
  minRedeemPoints: integer('min_redeem_points').notNull().default(100),
  welcomeBonusPoints: integer('welcome_bonus_points').notNull().default(25),
  milestoneOrderCount: integer('milestone_order_count').notNull().default(5),
  milestoneBonusPoints: integer('milestone_bonus_points').notNull().default(50),
  pointsExpiryDays: integer('points_expiry_days').notNull().default(365),
  updatedAtMs: bigint('updated_at_ms', { mode: 'number' }).notNull(),
  updatedBy: text('updated_by'),
});

export const loyaltyAccounts = pgTable(
  'loyalty_accounts',
  {
    customerId: text('customer_id')
      .primaryKey()
      .references(() => customers.id, { onDelete: 'cascade' }),
    restaurantId: text('restaurant_id').notNull(),
    pointsBalance: integer('points_balance').notNull().default(0),
    lifetimeEarned: integer('lifetime_earned').notNull().default(0),
    lifetimeRedeemed: integer('lifetime_redeemed').notNull().default(0),
    lifetimeReversed: integer('lifetime_reversed').notNull().default(0),
    tier: text('tier').notNull().default('Bronze'),
    updatedAtMs: bigint('updated_at_ms', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('idx_pg_loyalty_tenant_balance').on(table.restaurantId, table.pointsBalance),
  ],
);

export const loyaltyTransactions = pgTable(
  'loyalty_transactions',
  {
    id: text('id').primaryKey(),
    restaurantId: text('restaurant_id').notNull(),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    orderId: text('order_id'),
    txType: text('tx_type').notNull(),
    pointsDelta: integer('points_delta').notNull(),
    balanceAfter: integer('balance_after').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    expiresAtMs: bigint('expires_at_ms', { mode: 'number' }),
    summary: text('summary').notNull(),
    actorId: text('actor_id'),
    createdAtMs: bigint('created_at_ms', { mode: 'number' }).notNull(),
  },
  (table) => [
    uniqueIndex('uq_pg_loyalty_tx_idem').on(table.restaurantId, table.idempotencyKey),
  ],
);

export const coupons = pgTable(
  'coupons',
  {
    id: text('id').primaryKey(),
    restaurantId: text('restaurant_id').notNull(),
    code: text('code').notNull(),
    title: text('title').notNull(),
    discountType: text('discount_type').notNull(), // 'percent' | 'flat'
    discountValue: doublePrecision('discount_value').notNull(),
    minOrderAmount: doublePrecision('min_order_amount').notNull().default(0),
    maxDiscountAmount: doublePrecision('max_discount_amount'),
    usageLimitTotal: integer('usage_limit_total'),
    usageLimitPerCustomer: integer('usage_limit_per_customer').notNull().default(1),
    usedCount: integer('used_count').notNull().default(0),
    validFromMs: bigint('valid_from_ms', { mode: 'number' }),
    validUntilMs: bigint('valid_until_ms', { mode: 'number' }),
    targetSegment: text('target_segment'),
    active: boolean('active').notNull().default(true),
    createdAtMs: bigint('created_at_ms', { mode: 'number' }).notNull(),
  },
  (table) => [uniqueIndex('uq_pg_coupons_tenant_code').on(table.restaurantId, table.code)],
);

export const couponRedemptions = pgTable(
  'coupon_redemptions',
  {
    id: text('id').primaryKey(),
    restaurantId: text('restaurant_id').notNull(),
    couponId: text('coupon_id')
      .notNull()
      .references(() => coupons.id, { onDelete: 'cascade' }),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    orderId: text('order_id').notNull(),
    discountApplied: doublePrecision('discount_applied').notNull(),
    status: text('status').notNull().default('applied'),
    redeemedAtMs: bigint('redeemed_at_ms', { mode: 'number' }).notNull(),
  },
  (table) => [
    uniqueIndex('uq_pg_coupon_redemption_order').on(
      table.restaurantId,
      table.couponId,
      table.orderId,
    ),
  ],
);

// ---------- WhatsApp Cloud API, Campaigns & Suppression ----------

export const whatsappSettings = pgTable('whatsapp_settings', {
  restaurantId: text('restaurant_id').primaryKey(),
  enabled: boolean('enabled').notNull().default(false),
  phoneNumberId: text('phone_number_id'),
  wabaId: text('waba_id'),
  graphApiVersion: text('graph_api_version').notNull().default('v22.0'),
  encryptedAccessToken: text('encrypted_access_token'),
  encryptedAppSecret: text('encrypted_app_secret'),
  encryptedWebhookVerifyToken: text('encrypted_webhook_verify_token'),
  lastHealthStatus: text('last_health_status'),
  lastHealthCheckedAtMs: bigint('last_health_checked_at_ms', { mode: 'number' }),
  updatedAtMs: bigint('updated_at_ms', { mode: 'number' }).notNull(),
  updatedBy: text('updated_by'),
});

export const whatsappTemplates = pgTable(
  'whatsapp_templates',
  {
    id: text('id').primaryKey(),
    restaurantId: text('restaurant_id').notNull(),
    templateName: text('template_name').notNull(),
    language: text('language').notNull().default('en'),
    category: text('category').notNull(), // 'UTILITY' | 'MARKETING' | 'AUTHENTICATION'
    eventKey: text('event_key'),
    bodyPreview: text('body_preview').notNull(),
    variablesJson: jsonb('variables_json').$type<string[]>().notNull().default([]),
    approvalStatus: text('approval_status').notNull().default('pending'),
    active: boolean('active').notNull().default(true),
    updatedAtMs: bigint('updated_at_ms', { mode: 'number' }).notNull(),
  },
  (table) => [
    uniqueIndex('uq_pg_wa_templates_key').on(
      table.restaurantId,
      table.templateName,
      table.language,
    ),
  ],
);

export const whatsappCampaigns = pgTable(
  'whatsapp_campaigns',
  {
    id: text('id').primaryKey(),
    restaurantId: text('restaurant_id').notNull(),
    name: text('name').notNull(),
    campaignType: text('campaign_type').notNull(),
    templateId: text('template_id').references(() => whatsappTemplates.id, {
      onDelete: 'set null',
    }),
    segmentFilterJson: jsonb('segment_filter_json').notNull().default({}),
    scheduledForMs: bigint('scheduled_for_ms', { mode: 'number' }),
    status: text('status').notNull().default('draft'),
    estimatedAudience: integer('estimated_audience').notNull().default(0),
    sentCount: integer('sent_count').notNull().default(0),
    deliveredCount: integer('delivered_count').notNull().default(0),
    readCount: integer('read_count').notNull().default(0),
    failedCount: integer('failed_count').notNull().default(0),
    convertedOrders: integer('converted_orders').notNull().default(0),
    attributedRevenue: doublePrecision('attributed_revenue').notNull().default(0),
    createdBy: text('created_by'),
    approvedBy: text('approved_by'),
    createdAtMs: bigint('created_at_ms', { mode: 'number' }).notNull(),
    launchedAtMs: bigint('launched_at_ms', { mode: 'number' }),
  },
  (table) => [
    index('idx_pg_wa_campaigns_status').on(
      table.restaurantId,
      table.status,
      table.scheduledForMs,
    ),
  ],
);

export const whatsappCampaignRecipients = pgTable(
  'whatsapp_campaign_recipients',
  {
    id: text('id').primaryKey(),
    restaurantId: text('restaurant_id').notNull(),
    campaignId: text('campaign_id')
      .notNull()
      .references(() => whatsappCampaigns.id, { onDelete: 'cascade' }),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    whatsappE164: text('whatsapp_e164').notNull(),
    status: text('status').notNull().default('queued'),
    providerMessageId: text('provider_message_id'),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    sentAtMs: bigint('sent_at_ms', { mode: 'number' }),
    deliveredAtMs: bigint('delivered_at_ms', { mode: 'number' }),
  },
  (table) => [
    uniqueIndex('uq_pg_wa_campaign_recipient').on(table.campaignId, table.customerId),
  ],
);

export const whatsappMessageLogs = pgTable(
  'whatsapp_message_logs',
  {
    id: text('id').primaryKey(),
    restaurantId: text('restaurant_id').notNull(),
    customerId: text('customer_id'),
    orderId: text('order_id'),
    campaignId: text('campaign_id'),
    direction: text('direction').notNull().default('outbound'),
    messageCategory: text('message_category').notNull(),
    eventKey: text('event_key'),
    templateName: text('template_name'),
    toE164: text('to_e164').notNull(),
    providerMessageId: text('provider_message_id'),
    status: text('status').notNull().default('queued'),
    attemptCount: integer('attempt_count').notNull().default(0),
    idempotencyKey: text('idempotency_key').notNull(),
    errorSummary: text('error_summary'),
    createdAtMs: bigint('created_at_ms', { mode: 'number' }).notNull(),
    updatedAtMs: bigint('updated_at_ms', { mode: 'number' }).notNull(),
  },
  (table) => [
    uniqueIndex('uq_pg_wa_msg_idem').on(table.restaurantId, table.idempotencyKey),
    index('idx_pg_wa_msg_provider').on(table.providerMessageId),
  ],
);

export const whatsappAutomationRules = pgTable(
  'whatsapp_automation_rules',
  {
    id: text('id').primaryKey(),
    restaurantId: text('restaurant_id').notNull(),
    ruleKey: text('rule_key').notNull(),
    title: text('title').notNull(),
    enabled: boolean('enabled').notNull().default(false),
    templateId: text('template_id').references(() => whatsappTemplates.id, {
      onDelete: 'set null',
    }),
    cooldownHours: integer('cooldown_hours').notNull().default(24),
    maxPerCustomerPer30d: integer('max_per_customer_per_30d').notNull().default(4),
    configJson: jsonb('config_json').notNull().default({}),
    lastRunAtMs: bigint('last_run_at_ms', { mode: 'number' }),
    updatedAtMs: bigint('updated_at_ms', { mode: 'number' }).notNull(),
  },
  (table) => [uniqueIndex('uq_pg_wa_auto_rule').on(table.restaurantId, table.ruleKey)],
);

export const whatsappSuppressionList = pgTable(
  'whatsapp_suppression_list',
  {
    id: text('id').primaryKey(),
    restaurantId: text('restaurant_id').notNull(),
    whatsappE164: text('whatsapp_e164').notNull(),
    reason: text('reason').notNull(),
    source: text('source').notNull(),
    createdAtMs: bigint('created_at_ms', { mode: 'number' }).notNull(),
  },
  (table) => [
    uniqueIndex('uq_pg_wa_suppression').on(table.restaurantId, table.whatsappE164),
  ],
);

export const customerSelfServiceTokens = pgTable(
  'customer_self_service_tokens',
  {
    id: text('id').primaryKey(),
    restaurantId: text('restaurant_id').notNull(),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    expiresAtMs: bigint('expires_at_ms', { mode: 'number' }).notNull(),
    revokedAtMs: bigint('revoked_at_ms', { mode: 'number' }),
    createdAtMs: bigint('created_at_ms', { mode: 'number' }).notNull(),
  },
  (table) => [uniqueIndex('uq_pg_css_token_hash').on(table.tokenHash)],
);
