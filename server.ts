import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import express, { type Request, type Response, type NextFunction } from 'express';
import { createServer as createViteServer } from 'vite';
import { z } from 'zod';
import {
  analyzeCustomerSentiment,
  askRestaurantAssistant,
  evaluateRestaurantDecision,
  generateFoodRecommendations,
  generateRestaurantInsights,
  generateVoiceOrderParse,
  runGroundedIntelligence,
  streamMultiTurnChat,
  synthesizeVoiceReply,
  transcribeGeneralAudio,
  transcribeVoiceAudio,
} from './server/gemini.ts';
import { attachLiveAiWebSockets, broadcastRealtimeWsEvent } from './server/liveWs.ts';
import {
  attachOrderAsRound,
  buildBillingAnalyticsReport,
  closeTableSessionManual,
  ensureTableSessionSchema,
  getActiveSessionForTable,
  getTableSessionById,
  listTableSessions,
  markSessionBillingRequested,
  openOrGetTableSession,
  recordSessionPayment,
  recordStandalonePaymentTransaction,
  syncOrderIntoTableRound,
  transferTableSession,
} from './server/tableSessions.ts';
import {
  adminSetUserPassword,
  authenticateWithPassword,
  bootstrapSuperAdmin,
  canAccessRestaurant,
  changeOwnPassword,
  checkPermission,
  createCustomRole,
  createRbacUser,
  deleteCustomRole,
  getAuthStatus,
  getPublicSwitchableUsers,
  getSnapshot,
  getSystemRbacSnapshot,
  hydrateRbacFromCloud,
  logAccessAudit,
  resolveEffectiveSession,
  setUserPermissionOverrides,
  updateRbacUser,
  updateRolePermissions,
  upsertBranchAssignment,
  verifyRbacToken,
} from './server/rbac.ts';
import {
  ALLOWED_LOCAL_COLLECTIONS,
  PUBLIC_MENU_COLLECTIONS,
  acknowledgeBackupAlert,
  closeLocalDb,
  createBackupAlert,
  deleteLocalDoc,
  getAiUsageSummary,
  getLocalDbStats,
  getLocalDoc,
  getSnapshotMeta,
  listAiExecutionLogs,
  listLocalDocs,
  listSnapshotMeta,
  replaceLocalCollection,
  upsertLocalDoc,
} from './server/localDb.ts';
import { closePostgresPool } from './src/db/index.ts';
import {
  deletePgDoc,
  ensurePostgresSchema,
  getPostgresStatus,
  isPostgresConfigured,
  syncOrderToPostgres,
  upsertPgDoc,
} from './server/postgresStore.ts';
import {
  addToSuppressionList,
  adjustLoyaltyPoints,
  createCampaign,
  createCustomerPreferenceToken,
  deleteCoupon,
  estimateCampaignAudience,
  getCrmDashboardSummary,
  getCustomerPreferenceByToken,
  getCustomerProfile,
  getLoyaltySettings,
  getWhatsappSettingsPublic,
  listAutomationRules,
  listCampaigns,
  listCoupons,
  listCrmCustomers,
  listMessageLogs,
  listRecentConsents,
  listSuppressionList,
  listTemplates,
  previewLoyaltyRedemption,
  recordOrderInCrm,
  removeFromSuppressionList,
  saveLoyaltySettings,
  saveWhatsappSettings,
  updateAutomationRule,
  updateCustomerConsent,
  updateCustomerPreferenceByToken,
  updateCustomerProfileFields,
  upsertCoupon,
  upsertTemplate,
  validateCouponForOrder,
} from './server/crmStore.ts';
import {
  dispatchOrderLifecycleWhatsapp,
  launchMarketingCampaign,
  processDueScheduledCampaigns,
  processWhatsappWebhookPayload,
  sendWhatsappTemplateMessage,
  testWhatsappConnection,
  verifyWebhookChallenge,
  verifyWebhookSignature,
} from './server/whatsappService.ts';
import {
  AI_AGENT_REGISTRY,
  checkAiRateLimit,
  isAgentAllowedForRole,
  runOrchestratedAgentTask,
  sanitizePromptInput,
} from './server/aiOrchestrator.ts';
import {
  analyzeInventoryForecast,
  analyzeKitchenWorkload,
  assessDeliveryDelayRisk,
  buildExecutiveBrief,
  canTransitionOrderStatus,
  isOrderVisibleToKitchen,
  matchCustomerMenuQuery,
  validateOrderForAnomalies,
} from './src/lib/restaurantIntelligence.ts';
import {
  DEFAULT_FULFILLMENT_SETTINGS,
  buildFulfillmentAnalyticsReport,
  buildPickupQrPayload,
  calculateDeliveryQuote,
  generatePickupPin,
  getEffectiveBranchFulfillment,
} from './src/lib/fulfillment.ts';
import type {
  AdvancedState,
  AuditLogRecord,
  Branch,
  FulfillmentSettings,
  MenuProduct,
  OrderRecord,
  Restaurant,
  RestaurantTable,
} from './src/types.ts';
import {
  ALL_BACKUP_MODULES,
  analyzeRestorePreview,
  buildCsvBundleZip,
  buildFilteredBackupPayload,
  buildZipArchive,
  createSignedDownloadToken,
  createStoredSnapshot,
  createTempSqliteSnapshot,
  deleteStoredSnapshot,
  executeTransactionalRestore,
  getBackupDashboardTelemetry,
  getRetentionPolicy,
  hasScheduledSnapshot,
  readStoredSnapshotPayload,
  saveRetentionPolicy,
  verifyAllSnapshots,
  verifySignedDownloadToken,
  verifySnapshotIntegrity,
  type BackupPayload,
} from './server/backupEngine.ts';
import type { PermissionKey, RbacAction, RbacModuleKey } from './src/lib/rbacCatalog.ts';

dotenv.config();

const app = express();
function resolvePort(): number {
  const portFlagIdx = process.argv.indexOf('--port');
  if (portFlagIdx >= 0 && process.argv[portFlagIdx + 1]) {
    const parsed = Number(process.argv[portFlagIdx + 1]);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  const envPort = Number(process.env.PORT);
  if (Number.isFinite(envPort) && envPort > 0 && envPort !== 8080) return envPort;
  return 3000;
}

const PORT = resolvePort();
const isProduction = process.env.NODE_ENV === 'production';

// Ephemeral fallback secret (kept strictly in server memory; real key belongs in process.env)
const QR_SECRET = process.env.QR_SIGNING_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

// Rate limiter (per-scope + per-IP sliding window for /api/*)
const rateBucket = new Map<string, { count: number; resetAt: number }>();
let rateLimitSeq = 0;
function rateLimit(maxRequests: number, windowMs: number) {
  const scope = `rl-${++rateLimitSeq}`;
  return (req: Request, res: Response, next: NextFunction): void => {
    const ip = req.ip || req.socket.remoteAddress || 'local';
    const key = `${scope}:${ip}`;
    const now = Date.now();
    const entry = rateBucket.get(key);
    if (!entry || now > entry.resetAt) {
      rateBucket.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    if (entry.count >= maxRequests) {
      res.status(429).json({ error: 'Too many requests. Please slow down and try again.' });
      return;
    }
    entry.count += 1;
    next();
  };
}

// Security headers (iframe compatible in AI Studio preview)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.use(express.json({
  limit: '8mb',
  verify: (req, _res, buf) => {
    if (req.url?.startsWith('/api/webhooks/whatsapp')) {
      (req as Request & { rawBody?: Buffer }).rawBody = Buffer.from(buf);
    }
  },
}));
app.use('/api', rateLimit(180, 60_000));

// ---------- Helpers ----------
function signPayload(payloadB64: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function calculateTaxBreakdown(subtotal: number, currency: string, customTaxRate?: number) {
  const defaultRate =
    currency === 'INR' ? 5 : currency === 'AED' ? 5 : currency === 'SAR' ? 15 : 8;
  const taxRate = typeof customTaxRate === 'number' && customTaxRate >= 0 && customTaxRate <= 30
    ? customTaxRate
    : defaultRate;
  const cleanSubtotal = Math.max(0, Math.round(subtotal * 100) / 100);
  const taxAmount = Math.round(((cleanSubtotal * taxRate) / 100) * 100) / 100;
  const isGst = currency === 'INR';
  const cgstAmount = isGst ? Math.round((taxAmount / 2) * 100) / 100 : 0;
  const sgstAmount = isGst ? Math.round((taxAmount - cgstAmount) * 100) / 100 : 0;
  const totalAmount = Math.round((cleanSubtotal + taxAmount) * 100) / 100;
  return {
    subtotal: cleanSubtotal,
    taxRate,
    taxLabel: isGst ? `GST ${taxRate}%` : `VAT ${taxRate}%`,
    cgstAmount,
    sgstAmount,
    taxAmount,
    totalAmount,
  };
}

// ---------- Health Check ----------
app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

// ---------- Signed QR Code Endpoints ----------
const qrSignSchema = z.object({
  restaurantId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  tableId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  tableNumber: z.string().min(1).max(20),
});

app.post('/api/qr/sign', (req, res) => {
  const parsed = qrSignSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid QR signing parameters.' });
    return;
  }
  const payload = {
    restaurantId: parsed.data.restaurantId,
    tableId: parsed.data.tableId,
    tableNumber: parsed.data.tableNumber,
    iat: Date.now(),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signPayload(payloadB64, QR_SECRET);
  const token = `${payloadB64}.${sig}`;
  res.json({ token, payload });
});

app.get('/api/qr/verify', (req, res) => {
  const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';
  const parts = token.split('.');
  if (parts.length !== 2) {
    res.status(400).json({ valid: false, error: 'Malformed QR token.' });
    return;
  }
  const [payloadB64, sig] = parts;
  const expectedSig = signPayload(payloadB64, QR_SECRET);
  if (!safeEqual(sig, expectedSig)) {
    res.status(403).json({ valid: false, error: 'QR signature verification failed.' });
    return;
  }
  try {
    const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      restaurantId?: string;
      tableId?: string;
      tableNumber?: string;
      iat?: number;
    };
    if (!decoded.restaurantId || !decoded.tableId || !decoded.tableNumber) {
      res.status(400).json({ valid: false, error: 'Incomplete QR token payload.' });
      return;
    }
    res.json({ valid: true, ...decoded });
  } catch {
    res.status(400).json({ valid: false, error: 'Unable to decode QR token.' });
  }
});

// ---------- Server-Side Tax & Invoice Calculation ----------
const taxCalcSchema = z.object({
  subtotal: z.number().min(0).max(1_000_000),
  currency: z.enum(['INR', 'AED', 'SAR', 'USD']),
  taxRate: z.number().min(0).max(30).optional(),
  discountAmount: z.number().min(0).max(500_000).optional(),
});

app.post('/api/invoices/calculate', (req, res) => {
  const parsed = taxCalcSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid invoice calculation input.' });
    return;
  }
  const discount = parsed.data.discountAmount ?? 0;
  const discountedSubtotal = Math.max(0, parsed.data.subtotal - discount);
  const breakdown = calculateTaxBreakdown(discountedSubtotal, parsed.data.currency, parsed.data.taxRate);
  res.json({ ...breakdown, discountAmount: discount });
});

// ---------- Real-Time Live Order Relay (Phone QR → Supplier / Waiter / Kitchen Chief → Customer) ----------
const orderStatusEnum = z.enum([
  'new',
  'waiting_for_waiter',
  'accepted_by_waiter',
  'sent_to_kitchen',
  'accepted',
  'accepted_by_kitchen',
  'preparing',
  'on_hold',
  'partially_ready',
  'ready',
  'collected_by_waiter',
  'handed_over',
  'served',
  'completed',
  'cancelled',
]);

const orderItemSchema = z.object({
  productId: z.string().min(1).max(128),
  name: z.string().min(1).max(120),
  unitPrice: z.number().min(0).max(100_000),
  quantity: z.number().int().min(1).max(99),
  isVeg: z.boolean(),
  variantName: z.string().max(80).optional(),
  addonNames: z.array(z.string().max(80)).max(12).optional(),
  note: z.string().max(240).optional(),
  station: z.enum(['grill', 'fry', 'main', 'beverage', 'dessert']).optional(),
  cancelled: z.boolean().optional(),
  cancelledReason: z.string().max(200).optional(),
});

const statusHistoryEntrySchema = z.object({
  status: orderStatusEnum,
  at: z.string().max(48),
  by: z.string().max(120),
  userId: z.string().max(128).optional(),
});

const liveOrderSchema = z.object({
  id: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  restaurantId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  branchId: z.string().min(1).max(128).optional(),
  orderNumber: z.string().min(1).max(32),
  orderType: z.enum(['dine_in', 'takeaway', 'delivery']).optional(),
  tableId: z.string().min(1).max(128),
  tableNumber: z.string().min(1).max(20),
  customerId: z.string().min(1).max(128),
  customerName: z.string().min(1).max(80),
  customerPhone: z.string().max(32).optional(),
  customerCountryCode: z.string().max(8).optional(),
  customerWhatsapp: z.string().max(32).optional(),
  customerEmail: z.string().max(120).optional(),
  whatsappUpdatesConsent: z.boolean().optional(),
  whatsappConsentAt: z.string().max(48).optional(),
  whatsappMarketingConsent: z.boolean().optional(),
  whatsappMarketingConsentAt: z.string().max(48).optional(),
  whatsappConsentVersion: z.string().max(16).optional(),
  couponCode: z.string().max(40).optional(),
  loyaltyPointsRedeemed: z.number().int().min(0).max(500_000).optional(),
  loyaltyDiscountAmount: z.number().min(0).max(500_000).optional(),
  status: orderStatusEnum,
  paymentStatus: z.enum(['unpaid', 'partial', 'paid', 'refunded']).default('unpaid'),
  items: z.array(orderItemSchema).min(1).max(40),
  subtotal: z.number().min(0).max(1_000_000),
  taxAmount: z.number().min(0).max(300_000),
  discountAmount: z.number().min(0).max(500_000).optional(),
  totalAmount: z.number().min(0).max(1_300_000),
  paidAmount: z.number().min(0).max(1_300_000).default(0),
  cookingNotes: z.string().max(300).optional(),
  source: z.enum(['qr', 'waiter', 'pos', 'kiosk', 'kitchen_manual']),
  priority: z.enum(['normal', 'high', 'urgent', 'rush', 'vip', 'scheduled']).optional(),
  scheduledFor: z.string().max(48).optional(),
  groupParticipants: z.array(z.string().max(60)).max(20).optional(),
  supplierStatus: z.enum(['pending', 'received', 'dispatched']).optional(),
  supplierNotifiedAt: z.string().max(48).optional(),
  waiterNotifiedAt: z.string().max(48).optional(),
  estimatedPrepMinutes: z.number().int().min(1).max(180).optional(),
  estimatedReadyAt: z.number().optional(),
  approvedAt: z.string().max(48).optional(),
  approvedBy: z.string().max(80).optional(),
  customerNotifiedAt: z.string().max(48).optional(),
  prepStartedAtMs: z.number().optional(),
  prepPausedAtMs: z.number().optional(),
  pausedAccumulatedMs: z.number().min(0).optional(),
  servedAtMs: z.number().optional(),
  completedAtMs: z.number().optional(),
  waiterAcknowledgedAt: z.string().max(48).optional(),
  waiterAcknowledgedBy: z.string().max(80).optional(),
  // Waiter-mediated QR workflow metadata
  assignedWaiterId: z.string().max(128).optional(),
  assignedWaiterName: z.string().max(80).optional(),
  acceptedByWaiterId: z.string().max(128).optional(),
  acceptedByWaiterName: z.string().max(80).optional(),
  acceptedByWaiterAt: z.string().max(48).optional(),
  forwardedByWaiterId: z.string().max(128).optional(),
  forwardedByWaiterName: z.string().max(80).optional(),
  forwardedToKitchenAt: z.string().max(48).optional(),
  kitchenTicketId: z.string().max(64).optional(),
  acceptedByKitchenId: z.string().max(128).optional(),
  acceptedByKitchenName: z.string().max(80).optional(),
  acceptedByKitchenAt: z.string().max(48).optional(),
  collectedByWaiterId: z.string().max(128).optional(),
  collectedByWaiterName: z.string().max(80).optional(),
  collectedByWaiterAt: z.string().max(48).optional(),
  servedByWaiterId: z.string().max(128).optional(),
  servedByWaiterName: z.string().max(80).optional(),
  rejectedReason: z.string().max(240).optional(),
  rejectedBy: z.string().max(80).optional(),
  rejectedAt: z.string().max(48).optional(),
  itemStatuses: z.record(z.string(), z.enum(['pending', 'preparing', 'ready', 'cancelled'])).optional(),
  itemStations: z.record(z.string(), z.enum(['grill', 'fry', 'main', 'beverage', 'dessert'])).optional(),
  // Delivery & Takeaway / Pickup fulfillment metadata
  deliveryStatus: z.enum([
    'pending_preparation',
    'preparing',
    'ready_for_pickup',
    'assigned',
    'picked_up',
    'out_for_delivery',
    'delivered',
    'failed',
    'returned_cancelled',
  ]).optional(),
  assignedDriver: z.string().max(80).optional(),
  deliveryAddress: z.string().max(320).optional(),
  deliveryLandmark: z.string().max(160).optional(),
  deliveryLat: z.number().min(-90).max(90).optional(),
  deliveryLng: z.number().min(-180).max(180).optional(),
  deliveryDistanceKm: z.number().min(0).max(500).optional(),
  deliveryInstructions: z.string().max(300).optional(),
  deliveryCharge: z.number().min(0).max(50_000).optional(),
  deliveryFeeWaived: z.boolean().optional(),
  deliveryDriverPhone: z.string().max(32).optional(),
  actualHandoverAtMs: z.number().optional(),
  pickedUpAtMs: z.number().optional(),
  deliveredAtMs: z.number().optional(),
  deliveryFailureReason: z.string().max(240).optional(),
  takeawayStatus: z.enum([
    'new',
    'accepted',
    'preparing',
    'ready_for_pickup',
    'picked_up',
    'completed',
    'cancelled',
  ]).optional(),
  pickupType: z.enum(['asap', 'scheduled']).optional(),
  pickupSlot: z.string().max(64).optional(),
  pickupInstructions: z.string().max(300).optional(),
  pickupPin: z.string().max(12).optional(),
  pickupQrPayload: z.string().max(400).optional(),
  pickupVerifiedAt: z.string().max(48).optional(),
  pickupVerifiedBy: z.string().max(80).optional(),
  paymentGatewaySelected: z.string().max(40).optional(),
  tableSessionId: z.string().max(128).optional(),
  sessionCode: z.string().max(40).optional(),
  roundNumber: z.number().int().min(1).max(200).optional(),
  roundId: z.string().max(128).optional(),
  statusHistory: z.array(statusHistoryEntrySchema).min(1).max(60),
  createdAtMs: z.number(),
});

const liveOrderPatchSchema = z.object({
  restaurantId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  status: orderStatusEnum.optional(),
  paymentStatus: z.enum(['unpaid', 'partial', 'paid', 'refunded']).optional(),
  paidAmount: z.number().min(0).max(1_300_000).optional(),
  priority: z.enum(['normal', 'high', 'urgent', 'rush', 'vip', 'scheduled']).optional(),
  scheduledFor: z.string().max(48).optional(),
  supplierStatus: z.enum(['pending', 'received', 'dispatched']).optional(),
  supplierNotifiedAt: z.string().max(48).optional(),
  waiterNotifiedAt: z.string().max(48).optional(),
  estimatedPrepMinutes: z.number().int().min(1).max(180).optional(),
  estimatedReadyAt: z.number().optional(),
  approvedAt: z.string().max(48).optional(),
  approvedBy: z.string().max(80).optional(),
  customerNotifiedAt: z.string().max(48).optional(),
  prepStartedAtMs: z.number().optional(),
  prepPausedAtMs: z.number().nullable().optional(),
  pausedAccumulatedMs: z.number().min(0).optional(),
  holdReason: z.string().max(240).optional(),
  previousStatusBeforeHold: orderStatusEnum.optional(),
  assignedStation: z.enum(['grill', 'fry', 'main', 'beverage', 'dessert']).optional(),
  assignedStaffName: z.string().max(80).optional(),
  deliveryStatus: z.string().max(40).optional(),
  assignedDriver: z.string().max(80).optional(),
  deliveryAddress: z.string().max(320).optional(),
  deliveryLandmark: z.string().max(160).optional(),
  deliveryLat: z.number().min(-90).max(90).optional(),
  deliveryLng: z.number().min(-180).max(180).optional(),
  deliveryDistanceKm: z.number().min(0).max(500).optional(),
  deliveryInstructions: z.string().max(300).optional(),
  deliveryCharge: z.number().min(0).max(50_000).optional(),
  deliveryFeeWaived: z.boolean().optional(),
  deliveryDriverPhone: z.string().max(32).optional(),
  actualHandoverAtMs: z.number().optional(),
  pickedUpAtMs: z.number().optional(),
  deliveredAtMs: z.number().optional(),
  deliveryFailureReason: z.string().max(240).optional(),
  takeawayStatus: z.enum([
    'new',
    'accepted',
    'preparing',
    'ready_for_pickup',
    'picked_up',
    'completed',
    'cancelled',
  ]).optional(),
  pickupType: z.enum(['asap', 'scheduled']).optional(),
  pickupSlot: z.string().max(64).optional(),
  pickupInstructions: z.string().max(300).optional(),
  pickupPin: z.string().max(12).optional(),
  pickupQrPayload: z.string().max(400).optional(),
  pickupVerifiedAt: z.string().max(48).optional(),
  pickupVerifiedBy: z.string().max(80).optional(),
  paymentGatewaySelected: z.string().max(40).optional(),
  delayEscalated: z.boolean().optional(),
  cookingNotes: z.string().max(300).optional(),
  servedAtMs: z.number().optional(),
  completedAtMs: z.number().optional(),
  waiterAcknowledgedAt: z.string().max(48).optional(),
  waiterAcknowledgedBy: z.string().max(80).optional(),
  assignedWaiterId: z.string().max(128).optional(),
  assignedWaiterName: z.string().max(80).optional(),
  acceptedByWaiterId: z.string().max(128).optional(),
  acceptedByWaiterName: z.string().max(80).optional(),
  acceptedByWaiterAt: z.string().max(48).optional(),
  forwardedByWaiterId: z.string().max(128).optional(),
  forwardedByWaiterName: z.string().max(80).optional(),
  forwardedToKitchenAt: z.string().max(48).optional(),
  kitchenTicketId: z.string().max(64).optional(),
  acceptedByKitchenId: z.string().max(128).optional(),
  acceptedByKitchenName: z.string().max(80).optional(),
  acceptedByKitchenAt: z.string().max(48).optional(),
  collectedByWaiterId: z.string().max(128).optional(),
  collectedByWaiterName: z.string().max(80).optional(),
  collectedByWaiterAt: z.string().max(48).optional(),
  servedByWaiterId: z.string().max(128).optional(),
  servedByWaiterName: z.string().max(80).optional(),
  rejectedReason: z.string().max(240).optional(),
  rejectedBy: z.string().max(80).optional(),
  rejectedAt: z.string().max(48).optional(),
  itemStatuses: z.record(z.string(), z.enum(['pending', 'preparing', 'ready', 'cancelled'])).optional(),
  itemStations: z.record(z.string(), z.enum(['grill', 'fry', 'main', 'beverage', 'dessert'])).optional(),
  couponCode: z.string().max(40).optional(),
  tableId: z.string().min(1).max(128).optional(),
  tableNumber: z.string().min(1).max(20).optional(),
  items: z.array(orderItemSchema).min(1).max(40).optional(),
  subtotal: z.number().min(0).max(1_000_000).optional(),
  taxAmount: z.number().min(0).max(300_000).optional(),
  totalAmount: z.number().min(0).max(1_300_000).optional(),
  statusHistory: z.array(statusHistoryEntrySchema).min(1).max(60).optional(),
  order: liveOrderSchema.optional(),
});

const realtimeEventEnum = z.enum([
  'ORDER_CREATED',
  'ORDER_ACCEPTED',
  'PREPARATION_STARTED',
  'PREPARATION_TIME_UPDATED',
  'ORDER_DELAYED',
  'FOOD_READY',
  'WAITER_ACKNOWLEDGED',
  'ORDER_SERVED',
  'BILL_REQUESTED',
  'PAYMENT_COMPLETED',
  'PARTIAL_PAYMENT_COMPLETED',
  'WAITER_CALLED',
  'SESSION_OPENED',
  'ROUND_ORDERED',
  'ROUND_STATUS_UPDATED',
  'SESSION_CLOSED',
]);

const notificationCreateSchema = z.object({
  id: z.string().min(1).max(128).optional(),
  restaurantId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  eventType: realtimeEventEnum,
  targetRole: z.enum(['all', 'kitchen', 'waiter', 'customer', 'admin']),
  orderId: z.string().max(128).optional(),
  orderNumber: z.string().max(40).optional(),
  tableNumber: z.string().max(24).optional(),
  title: z.string().min(1).max(120),
  message: z.string().min(1).max(320),
  dedupeKey: z.string().min(1).max(200),
});

interface ServerNotification {
  id: string;
  restaurantId: string;
  eventType: z.infer<typeof realtimeEventEnum>;
  targetRole: 'all' | 'kitchen' | 'waiter' | 'customer' | 'admin';
  orderId?: string;
  orderNumber?: string;
  tableNumber?: string;
  title: string;
  message: string;
  dedupeKey: string;
  createdAtMs: number;
  acknowledgedAt?: string;
  acknowledgedBy?: string;
}

interface SseClientEntry {
  res: Response;
  role: string;
}
type LiveOrderPayload = z.infer<typeof liveOrderSchema>;
const liveOrdersByRestaurant = new Map<string, LiveOrderPayload[]>();
const sseClientsByRestaurant = new Map<string, Set<SseClientEntry>>();
const notificationsByRestaurant = new Map<string, ServerNotification[]>();
const dedupeKeysByRestaurant = new Map<string, Set<string>>();
const MAX_LIVE_ORDERS_PER_TENANT = 120;
const MAX_NOTIFICATIONS_PER_TENANT = 200;

// Hydrate live orders and notifications from local SQLite database
function hydrateLiveStateFromLocalDb(): void {
  liveOrdersByRestaurant.clear();
  notificationsByRestaurant.clear();
  dedupeKeysByRestaurant.clear();

  const savedOrders = listLocalDocs<LiveOrderPayload>('orders');
  for (const ord of savedOrders) {
    if (!ord?.restaurantId || !ord?.id) continue;
    const list = liveOrdersByRestaurant.get(ord.restaurantId) ?? [];
    if (!list.some((x) => x.id === ord.id) && list.length < MAX_LIVE_ORDERS_PER_TENANT) {
      list.push(ord);
      liveOrdersByRestaurant.set(ord.restaurantId, list);
    }
  }
  const savedNotifs = listLocalDocs<ServerNotification>('notifications');
  for (const n of savedNotifs) {
    if (!n?.restaurantId || !n?.id || !n?.dedupeKey) continue;
    const list = notificationsByRestaurant.get(n.restaurantId) ?? [];
    if (!list.some((x) => x.id === n.id) && list.length < MAX_NOTIFICATIONS_PER_TENANT) {
      list.push(n);
      notificationsByRestaurant.set(n.restaurantId, list);
    }
    let seen = dedupeKeysByRestaurant.get(n.restaurantId);
    if (!seen) {
      seen = new Set<string>();
      dedupeKeysByRestaurant.set(n.restaurantId, seen);
    }
    seen.add(n.dedupeKey);
  }
}
hydrateLiveStateFromLocalDb();

function broadcastOrderEvent(
  restaurantId: string,
  event: 'order:created' | 'order:updated',
  order: LiveOrderPayload,
) {
  broadcastRealtimeWsEvent(restaurantId, event, order);
  const clients = sseClientsByRestaurant.get(restaurantId);
  if (!clients || clients.size === 0) return;
  const frame = `event: ${event}\ndata: ${JSON.stringify(order)}\n\n`;
  for (const client of clients) {
    // Kitchen SSE clients must never receive unforwarded QR/kiosk orders
    if (client.role === 'kitchen' && !isOrderVisibleToKitchen(order)) continue;
    try {
      client.res.write(frame);
    } catch {
      clients.delete(client);
    }
  }
}

function broadcastNotificationEvent(
  restaurantId: string,
  event: 'notification' | 'notification:updated',
  notif: ServerNotification,
) {
  broadcastRealtimeWsEvent(restaurantId, event, notif);
  const clients = sseClientsByRestaurant.get(restaurantId);
  if (!clients || clients.size === 0) return;
  const frame = `event: ${event}\ndata: ${JSON.stringify(notif)}\n\n`;
  for (const client of clients) {
    try {
      client.res.write(frame);
    } catch {
      clients.delete(client);
    }
  }
}

function pushAndBroadcastNotification(
  input: Omit<ServerNotification, 'id' | 'createdAtMs'> & { id?: string; createdAtMs?: number },
): { notification: ServerNotification; duplicate: boolean } {
  const rId = input.restaurantId;
  let seen = dedupeKeysByRestaurant.get(rId);
  if (!seen) {
    seen = new Set<string>();
    dedupeKeysByRestaurant.set(rId, seen);
  }
  const existingList = notificationsByRestaurant.get(rId) ?? [];
  if (seen.has(input.dedupeKey)) {
    const existing = existingList.find((n) => n.dedupeKey === input.dedupeKey);
    if (existing) return { notification: existing, duplicate: true };
  }
  seen.add(input.dedupeKey);
  const notif: ServerNotification = {
    id: input.id || `ntf-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
    restaurantId: rId,
    eventType: input.eventType,
    targetRole: input.targetRole,
    orderId: input.orderId,
    orderNumber: input.orderNumber,
    tableNumber: input.tableNumber,
    title: input.title,
    message: input.message,
    dedupeKey: input.dedupeKey,
    createdAtMs: input.createdAtMs ?? Date.now(),
  };
  const next = [notif, ...existingList].slice(0, MAX_NOTIFICATIONS_PER_TENANT);
  notificationsByRestaurant.set(rId, next);
  upsertLocalDoc('notifications', notif.id, notif);
  broadcastNotificationEvent(rId, 'notification', notif);
  return { notification: notif, duplicate: false };
}

app.get('/api/notifications', (req, res) => {
  const restaurantId = typeof req.query.restaurantId === 'string' ? req.query.restaurantId.trim() : '';
  if (!restaurantId || !/^[a-zA-Z0-9_-]+$/.test(restaurantId)) {
    res.status(400).json({ error: 'Valid restaurantId query parameter is required.' });
    return;
  }
  res.json({ notifications: notificationsByRestaurant.get(restaurantId) ?? [] });
});

app.post('/api/notifications', (req, res) => {
  const parsed = notificationCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid notification payload.' });
    return;
  }
  const result = pushAndBroadcastNotification(parsed.data);
  res.status(result.duplicate ? 200 : 201).json(result);
});

app.patch('/api/notifications/:id/ack', (req, res) => {
  const id = req.params.id.trim();
  const restaurantId = typeof req.body?.restaurantId === 'string' ? req.body.restaurantId.trim() : '';
  const acknowledgedBy = typeof req.body?.acknowledgedBy === 'string' ? req.body.acknowledgedBy.trim().slice(0, 80) : 'Staff';
  if (!id || !restaurantId || !/^[a-zA-Z0-9_-]+$/.test(restaurantId)) {
    res.status(400).json({ error: 'Valid notification id and restaurantId are required.' });
    return;
  }
  const list = notificationsByRestaurant.get(restaurantId) ?? [];
  const idx = list.findIndex((n) => n.id === id);
  if (idx < 0) {
    res.status(404).json({ error: 'Notification not found.' });
    return;
  }
  const updated: ServerNotification = {
    ...list[idx],
    acknowledgedAt: list[idx].acknowledgedAt || new Date().toISOString(),
    acknowledgedBy: list[idx].acknowledgedBy || acknowledgedBy,
  };
  const next = [...list];
  next[idx] = updated;
  notificationsByRestaurant.set(restaurantId, next);
  upsertLocalDoc('notifications', updated.id, updated);
  broadcastNotificationEvent(restaurantId, 'notification:updated', updated);
  res.json({ notification: updated });
});

app.get('/api/orders/live', (req, res) => {
  const restaurantId = typeof req.query.restaurantId === 'string' ? req.query.restaurantId.trim() : '';
  const viewerRole = typeof req.query.role === 'string' ? req.query.role.trim().toLowerCase() : '';
  if (!restaurantId || !/^[a-zA-Z0-9_-]+$/.test(restaurantId)) {
    res.status(400).json({ error: 'Valid restaurantId query parameter is required.' });
    return;
  }
  const list = liveOrdersByRestaurant.get(restaurantId) ?? [];
  const filtered = viewerRole === 'kitchen' ? list.filter((o) => isOrderVisibleToKitchen(o)) : list;
  res.json({ orders: filtered });
});

const paymentMethodKeyEnum = z.enum([
  'cash',
  'card',
  'online',
  'cod',
  'cop',
  'upi',
  'apple_pay',
  'mada',
  'stc_pay',
  'tap',
  'hyperpay',
  'paytabs',
  'tabby',
  'tamara',
]);

const branchFulfillmentOverrideSchema = z.object({
  deliveryEnabled: z.boolean().optional(),
  takeawayEnabled: z.boolean().optional(),
  deliveryCharge: z.number().min(0).max(50_000).optional(),
  freeDeliveryThreshold: z.number().min(0).max(500_000).optional(),
  deliveryRadiusKm: z.number().min(0.5).max(150).optional(),
  minDeliveryOrderAmount: z.number().min(0).max(500_000).optional(),
  estimatedDeliveryMinutes: z.number().int().min(5).max(240).optional(),
  pickupPrepMinutes: z.number().int().min(5).max(180).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});

const fulfillmentSettingsSchema = z.object({
  restaurantId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  deliveryEnabled: z.boolean(),
  takeawayEnabled: z.boolean(),
  deliveryCharge: z.number().min(0).max(50_000),
  freeDeliveryThreshold: z.number().min(0).max(500_000),
  deliveryRadiusKm: z.number().min(0.5).max(150),
  minDeliveryOrderAmount: z.number().min(0).max(500_000),
  estimatedDeliveryMinutes: z.number().int().min(5).max(240),
  pickupPrepMinutes: z.number().int().min(5).max(180),
  pickupTimeSlots: z.array(z.string().min(1).max(64)).min(1).max(48),
  paymentMethods: z.record(paymentMethodKeyEnum, z.boolean()),
  branchOverrides: z.record(z.string().max(128), branchFulfillmentOverrideSchema).default({}),
});

function getTenantFulfillmentSettings(restaurantId: string): FulfillmentSettings {
  const stored = getLocalDoc<Partial<FulfillmentSettings>>('fulfillmentSettings', restaurantId);
  return {
    ...DEFAULT_FULFILLMENT_SETTINGS,
    ...(stored || {}),
    paymentMethods: {
      ...DEFAULT_FULFILLMENT_SETTINGS.paymentMethods,
      ...(stored?.paymentMethods || {}),
    },
    branchOverrides: {
      ...DEFAULT_FULFILLMENT_SETTINGS.branchOverrides,
      ...(stored?.branchOverrides || {}),
    },
    pickupTimeSlots:
      Array.isArray(stored?.pickupTimeSlots) && stored.pickupTimeSlots.length > 0
        ? stored.pickupTimeSlots
        : DEFAULT_FULFILLMENT_SETTINGS.pickupTimeSlots,
  };
}

function getTenantBranch(restaurantId: string, branchId?: string): Branch | undefined {
  const branches = listLocalDocs<Branch>('branches').filter((b) => b.restaurantId === restaurantId);
  if (branchId) {
    return branches.find((b) => b.id === branchId) ?? branches[0];
  }
  return branches[0];
}

app.get('/api/fulfillment/settings', (req, res) => {
  const restaurantId = typeof req.query.restaurantId === 'string' ? req.query.restaurantId.trim() : '';
  if (!restaurantId || !/^[a-zA-Z0-9_-]+$/.test(restaurantId)) {
    res.status(400).json({ error: 'Valid restaurantId query parameter is required.' });
    return;
  }
  res.json({ settings: getTenantFulfillmentSettings(restaurantId) });
});

app.put('/api/fulfillment/settings', requireRbac('settings', 'edit'), (req, res) => {
  const session = getAuthenticatedRbac(req);
  const parsed = fulfillmentSettingsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid fulfillment settings payload.' });
    return;
  }
  const { restaurantId, ...rest } = parsed.data;
  if (session && !canAccessRestaurant(session, restaurantId)) {
    res.status(403).json({ error: 'Access denied for this restaurant.' });
    return;
  }
  const nextSettings: FulfillmentSettings = {
    ...DEFAULT_FULFILLMENT_SETTINGS,
    ...rest,
    paymentMethods: {
      ...DEFAULT_FULFILLMENT_SETTINGS.paymentMethods,
      ...rest.paymentMethods,
    },
    branchOverrides: rest.branchOverrides ?? {},
  };
  upsertLocalDoc('fulfillmentSettings', restaurantId, {
    id: restaurantId,
    restaurantId,
    ...nextSettings,
    updatedAt: new Date().toISOString(),
  });
  if (isPostgresConfigured()) {
    void upsertPgDoc('fulfillmentSettings', restaurantId, {
      id: restaurantId,
      restaurantId,
      ...nextSettings,
      updatedAt: new Date().toISOString(),
    });
  }
  res.json({ settings: nextSettings });
});

const deliveryQuoteSchema = z.object({
  restaurantId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  branchId: z.string().min(1).max(128).optional(),
  subtotal: z.number().min(0).max(1_000_000),
  customerLat: z.number().min(-90).max(90).optional(),
  customerLng: z.number().min(-180).max(180).optional(),
});

app.post('/api/fulfillment/delivery-quote', (req, res) => {
  const parsed = deliveryQuoteSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid delivery quote payload.' });
    return;
  }
  const settings = getTenantFulfillmentSettings(parsed.data.restaurantId);
  const branch = getTenantBranch(parsed.data.restaurantId, parsed.data.branchId);
  const quote = calculateDeliveryQuote({
    settings,
    branch,
    subtotal: parsed.data.subtotal,
    customerLat: parsed.data.customerLat,
    customerLng: parsed.data.customerLng,
  });
  res.json({ quote, branchId: branch?.id });
});

app.post('/api/orders/live', async (req, res) => {
  const parsed = liveOrderSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid live order payload.' });
    return;
  }
  const nowIso = new Date().toISOString();
  const effectiveOrderType = parsed.data.orderType ?? 'dine_in';
  const isQrOrKiosk = parsed.data.source === 'qr' || parsed.data.source === 'kiosk';
  // Enforce waiter-mediated QR flow ONLY for Dine-In QR/kiosk orders.
  // Delivery and Takeaway orders bypass the waiter queue and go directly to POS & KDS.
  const isDineInQrOrKiosk = effectiveOrderType === 'dine_in' && isQrOrKiosk;
  const settings = getTenantFulfillmentSettings(parsed.data.restaurantId);
  const branch = getTenantBranch(parsed.data.restaurantId, parsed.data.branchId);
  const effectiveBranchConfig = getEffectiveBranchFulfillment(settings, branch?.id, branch);

  let serverDeliveryCharge = 0;
  let serverDeliveryFeeWaived = false;
  let serverDeliveryDistanceKm = parsed.data.deliveryDistanceKm;
  let serverEtaMinutes = parsed.data.estimatedPrepMinutes;
  let serverTotalAmount = parsed.data.totalAmount;

  if (effectiveOrderType === 'delivery') {
    if (!parsed.data.deliveryAddress || parsed.data.deliveryAddress.trim().length < 5) {
      res.status(400).json({ error: 'A valid delivery address is required for Delivery orders.' });
      return;
    }
    const quote = calculateDeliveryQuote({
      settings,
      branch,
      subtotal: parsed.data.subtotal,
      customerLat: parsed.data.deliveryLat,
      customerLng: parsed.data.deliveryLng,
    });
    if (!quote.deliverable) {
      res.status(400).json({
        error: quote.reason || 'Delivery is currently unavailable for this order.',
        quote,
      });
      return;
    }
    serverDeliveryCharge = quote.deliveryCharge;
    serverDeliveryFeeWaived = quote.freeDeliveryWaived;
    serverDeliveryDistanceKm = quote.distanceKm ?? serverDeliveryDistanceKm;
    serverEtaMinutes = quote.estimatedDeliveryMinutes;
    const discounts = (parsed.data.discountAmount ?? 0) + (parsed.data.loyaltyDiscountAmount ?? 0);
    const recomputed = Math.max(
      0,
      Math.round((parsed.data.subtotal - discounts + parsed.data.taxAmount + serverDeliveryCharge) * 100) / 100,
    );
    serverTotalAmount = recomputed;
  } else if (effectiveOrderType === 'takeaway') {
    if (!effectiveBranchConfig.takeawayEnabled) {
      res.status(400).json({ error: 'Takeaway / Pickup is currently disabled for this branch.' });
      return;
    }
    serverEtaMinutes = serverEtaMinutes ?? effectiveBranchConfig.pickupPrepMinutes;
  }

  const isTakeaway = effectiveOrderType === 'takeaway';
  const isDelivery = effectiveOrderType === 'delivery';
  const serverPickupPin = isTakeaway ? generatePickupPin() : undefined;
  const serverPickupQrPayload =
    isTakeaway && serverPickupPin
      ? buildPickupQrPayload(parsed.data.id, parsed.data.orderNumber, serverPickupPin)
      : undefined;

  const isOnlineAutoConfirmed =
    (isTakeaway || isDelivery) &&
    parsed.data.paymentStatus === 'paid' &&
    parsed.data.paymentGatewaySelected !== 'cod' &&
    parsed.data.paymentGatewaySelected !== 'cop';

  const initialStatus = isDineInQrOrKiosk
    ? 'waiting_for_waiter'
    : isTakeaway || isDelivery
      ? isOnlineAutoConfirmed
        ? 'accepted'
        : 'new'
      : parsed.data.status;

  const order: LiveOrderPayload = {
    ...parsed.data,
    orderType: effectiveOrderType,
    branchId: parsed.data.branchId || branch?.id,
    status: initialStatus,
    deliveryCharge: isDelivery ? serverDeliveryCharge : 0,
    deliveryFeeWaived: isDelivery ? serverDeliveryFeeWaived : false,
    deliveryDistanceKm: isDelivery ? serverDeliveryDistanceKm : undefined,
    deliveryStatus: isDelivery ? parsed.data.deliveryStatus ?? 'pending_preparation' : undefined,
    takeawayStatus: isTakeaway ? (isOnlineAutoConfirmed ? 'accepted' : 'new') : undefined,
    pickupType: isTakeaway ? parsed.data.pickupType ?? 'asap' : undefined,
    pickupSlot: isTakeaway ? parsed.data.pickupSlot : undefined,
    pickupInstructions: isTakeaway ? parsed.data.pickupInstructions : undefined,
    pickupPin: serverPickupPin,
    pickupQrPayload: serverPickupQrPayload,
    estimatedPrepMinutes: serverEtaMinutes,
    totalAmount: serverTotalAmount,
    kitchenTicketId: isDineInQrOrKiosk
      ? undefined
      : parsed.data.kitchenTicketId ||
        (isDelivery || isTakeaway
          ? `KOT-${parsed.data.orderNumber.replace(/[^A-Z0-9]/gi, '').slice(-4)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`
          : undefined),
    forwardedToKitchenAt: isDineInQrOrKiosk
      ? undefined
      : parsed.data.forwardedToKitchenAt || (isDelivery || isTakeaway ? nowIso : undefined),
    forwardedByWaiterId: isDineInQrOrKiosk ? undefined : parsed.data.forwardedByWaiterId,
    forwardedByWaiterName: isDineInQrOrKiosk ? undefined : parsed.data.forwardedByWaiterName,
    supplierStatus: parsed.data.supplierStatus ?? (isDineInQrOrKiosk ? 'pending' : 'received'),
    supplierNotifiedAt: isDineInQrOrKiosk ? undefined : parsed.data.supplierNotifiedAt ?? nowIso,
    waiterNotifiedAt: parsed.data.waiterNotifiedAt ?? nowIso,
    statusHistory: isDineInQrOrKiosk
      ? [
          {
            status: 'waiting_for_waiter',
            at: parsed.data.statusHistory[0]?.at || nowIso,
            by: parsed.data.statusHistory[0]?.by || `QR Menu · Table ${parsed.data.tableNumber} (Waiting for Waiter)`,
            userId: parsed.data.customerId,
          },
        ]
      : [
          ...parsed.data.statusHistory,
          ...(isOnlineAutoConfirmed
            ? [
                {
                  status: 'accepted' as const,
                  at: nowIso,
                  by: `Auto-confirmed (${isTakeaway ? 'Takeaway' : 'Delivery'} Online Payment)`,
                  userId: parsed.data.customerId,
                },
              ]
            : []),
        ],
  };
  const existing = liveOrdersByRestaurant.get(order.restaurantId) ?? [];
  const alreadyExists = existing.some((o) => o.id === order.id);

  // Attach Dine-In orders cleanly as a Round on the table's open TableSession
  let attachedSessionResult: ReturnType<typeof attachOrderAsRound> = null;
  if (effectiveOrderType === 'dine_in' && order.tableId && order.tableId !== 'kitchen-direct') {
    const restDoc = getLocalDoc<Restaurant>('restaurants', order.restaurantId);
    attachedSessionResult = attachOrderAsRound({
      order: order as unknown as OrderRecord,
      sessionId: order.tableSessionId,
      currency: restDoc?.currency || 'AED',
      placedBy: order.customerName || order.source,
    });
    if (attachedSessionResult) {
      order.tableSessionId = attachedSessionResult.session.id;
      order.sessionCode = attachedSessionResult.session.sessionCode;
      order.roundNumber = attachedSessionResult.round.roundNumber;
      order.roundId = attachedSessionResult.round.id;
    }
  }

  const next = [order, ...existing.filter((o) => o.id !== order.id)].slice(0, MAX_LIVE_ORDERS_PER_TENANT);
  liveOrdersByRestaurant.set(order.restaurantId, next);
  upsertLocalDoc('orders', order.id, order);
  if (isPostgresConfigured()) {
    void upsertPgDoc('orders', order.id, order);
    void syncOrderToPostgres(order);
  }
  let consentToken: string | undefined;
  try {
    const crmResult = await recordOrderInCrm(order);
    if (crmResult.customerId && order.source === 'qr') {
      consentToken = await createCustomerPreferenceToken(order.restaurantId, crmResult.customerId);
    }
    if (!alreadyExists) {
      void dispatchOrderLifecycleWhatsapp({
        restaurantId: order.restaurantId,
        orderId: order.id,
        orderNumber: order.orderNumber,
        orderType: order.orderType,
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        customerCountryCode: order.customerCountryCode,
        customerWhatsapp: order.customerWhatsapp,
        whatsappUpdatesConsent: order.whatsappUpdatesConsent,
        totalAmount: order.totalAmount,
        estimatedPrepMinutes: order.estimatedPrepMinutes,
        pickupPin: order.pickupPin,
        pickupSlot: order.pickupSlot,
        driverName: order.assignedDriver,
        eventKey: 'order_confirmed',
      }).catch((err) => console.warn('[whatsapp] Order confirmed send error:', err));
    }
  } catch (err) {
    console.warn('[crm] Order sync error:', err);
  }
  broadcastOrderEvent(order.restaurantId, 'order:created', order);
  if (attachedSessionResult) {
    broadcastRealtimeWsEvent(order.restaurantId, 'session:updated', attachedSessionResult.session);
  }
  if (!alreadyExists) {
    const roundBadge = attachedSessionResult
      ? `Round ${attachedSessionResult.round.roundNumber} · ${attachedSessionResult.session.sessionCode}`
      : '';
    if (isDineInQrOrKiosk) {
      // Alert ONLY the waiter dashboard — never kitchen staff prior to forwarding
      pushAndBroadcastNotification({
        restaurantId: order.restaurantId,
        eventType: attachedSessionResult && attachedSessionResult.round.roundNumber > 1 ? 'ROUND_ORDERED' : 'ORDER_CREATED',
        targetRole: 'waiter',
        orderId: order.id,
        orderNumber: order.orderNumber,
        tableNumber: order.tableNumber,
        title: attachedSessionResult && attachedSessionResult.round.roundNumber > 1
          ? `Round ${attachedSessionResult.round.roundNumber} Ordered · Table ${order.tableNumber}`
          : `New QR Order ${order.orderNumber} (Waiting)`,
        message: `${roundBadge ? `${roundBadge} · ` : ''}Table ${order.tableNumber}${order.assignedWaiterName ? ` (${order.assignedWaiterName})` : ''}: ${order.items.map((i) => `${i.quantity}× ${i.name}`).join(', ')}`,
        dedupeKey: `ORDER_CREATED:waiter:${order.id}`,
      });
    } else {
      const typeLabel =
        order.orderType === 'delivery'
          ? 'DELIVERY'
          : order.orderType === 'takeaway'
            ? 'TAKEAWAY'
            : `Table ${order.tableNumber}${roundBadge ? ` (${roundBadge})` : ''}`;
      pushAndBroadcastNotification({
        restaurantId: order.restaurantId,
        eventType: attachedSessionResult && attachedSessionResult.round.roundNumber > 1 ? 'ROUND_ORDERED' : 'ORDER_CREATED',
        targetRole: 'kitchen',
        orderId: order.id,
        orderNumber: order.orderNumber,
        tableNumber: order.tableNumber,
        title: attachedSessionResult && attachedSessionResult.round.roundNumber > 1
          ? `Round ${attachedSessionResult.round.roundNumber} · Table ${order.tableNumber} (${order.orderNumber})`
          : `New ${order.orderType === 'delivery' ? 'Delivery' : order.orderType === 'takeaway' ? 'Takeaway' : 'Order'} ${order.orderNumber}`,
        message: `${typeLabel}: ${order.items.map((i) => `${i.name} × ${i.quantity}`).join(', ')}`,
        dedupeKey: `ORDER_CREATED:${order.id}`,
      });
      if (order.orderType === 'delivery' || order.orderType === 'takeaway') {
        pushAndBroadcastNotification({
          restaurantId: order.restaurantId,
          eventType: 'ORDER_CREATED',
          targetRole: 'admin',
          orderId: order.id,
          orderNumber: order.orderNumber,
          tableNumber: order.tableNumber,
          title: `New ${order.orderType === 'delivery' ? 'Delivery' : 'Takeaway'} Order ${order.orderNumber}`,
          message:
            order.orderType === 'delivery'
              ? `${order.customerName} · ${order.deliveryAddress || 'Delivery address'}`
              : `${order.customerName} · ${order.pickupSlot || 'ASAP Pickup'}`,
          dedupeKey: `ORDER_CREATED:admin:${order.id}`,
        });
      }
    }
  }
  res.status(201).json({
    order,
    ...(attachedSessionResult ? { session: attachedSessionResult.session, round: attachedSessionResult.round } : {}),
    ...(consentToken ? { consentToken } : {}),
  });
});

// Shared RBAC transition role validator for waiter-mediated QR ordering
function isTransitionAllowedForSession(
  session: NonNullable<ReturnType<typeof resolveEffectiveSession>>,
  nextStatus: z.infer<typeof orderStatusEnum>,
): { allowed: boolean; requiredLabel: string } {
  if (session.isSuperAdmin) return { allowed: true, requiredLabel: 'admin' };
  const roleKeys = session.roles.map((r) => `${r.id} ${r.name}`.toLowerCase());
  const isManagerOrOwner = roleKeys.some((k) => /(admin|owner|manager)/.test(k));
  if (isManagerOrOwner) return { allowed: true, requiredLabel: 'manager' };

  const isWaiterRole = roleKeys.some((k) => /waiter|server|floor/.test(k));
  const isKitchenRole = roleKeys.some((k) => /kitchen|chef|cook/.test(k));
  const isCashierRole = roleKeys.some((k) => /cashier|counter|pos/.test(k));

  if (nextStatus === 'accepted_by_waiter' || nextStatus === 'sent_to_kitchen' || nextStatus === 'collected_by_waiter' || nextStatus === 'served') {
    const permOk =
      checkPermission(session, 'waiter_dashboard', 'edit') ||
      checkPermission(session, 'waiter_dashboard', 'approve');
    return {
      allowed: isWaiterRole || permOk,
      requiredLabel: 'waiter_dashboard:edit',
    };
  }
  if (nextStatus === 'handed_over' || nextStatus === 'completed') {
    const permOk =
      checkPermission(session, 'order_management', 'edit') ||
      checkPermission(session, 'payments', 'create') ||
      checkPermission(session, 'waiter_dashboard', 'edit');
    return {
      allowed: isCashierRole || isWaiterRole || permOk,
      requiredLabel: 'order_management:edit',
    };
  }
  if (nextStatus === 'accepted_by_kitchen' || nextStatus === 'accepted' || nextStatus === 'preparing' || nextStatus === 'on_hold' || nextStatus === 'partially_ready' || nextStatus === 'ready') {
    const permOk =
      checkPermission(session, 'kitchen_display', 'edit') ||
      checkPermission(session, 'kitchen_display', 'approve') ||
      checkPermission(session, 'order_management', 'edit');
    return {
      allowed: isKitchenRole || isCashierRole || permOk,
      requiredLabel: 'kitchen_display:edit',
    };
  }
  if (nextStatus === 'cancelled') {
    const permOk =
      checkPermission(session, 'order_management', 'delete') ||
      checkPermission(session, 'waiter_dashboard', 'delete');
    return {
      allowed: permOk,
      requiredLabel: 'order_management:delete',
    };
  }
  return {
    allowed:
      checkPermission(session, 'order_management', 'edit') ||
      checkPermission(session, 'waiter_dashboard', 'edit') ||
      checkPermission(session, 'kitchen_display', 'edit') ||
      isCashierRole,
    requiredLabel: 'order_management:edit',
  };
}

function routeOrderTransitionNotifications(
  restaurantId: string,
  prevStatus: string | undefined,
  updated: LiveOrderPayload,
) {
  if (updated.status === 'sent_to_kitchen' && prevStatus !== 'sent_to_kitchen') {
    pushAndBroadcastNotification({
      restaurantId,
      eventType: 'ORDER_CREATED',
      targetRole: 'kitchen',
      orderId: updated.id,
      orderNumber: updated.orderNumber,
      tableNumber: updated.tableNumber,
      title: `Kitchen Ticket ${updated.kitchenTicketId || updated.orderNumber}`,
      message: `Table ${updated.tableNumber} forwarded by ${updated.forwardedByWaiterName || 'Waiter'}: ${updated.items.map((i) => `${i.quantity}× ${i.name}`).join(', ')}`,
      dedupeKey: `SENT_TO_KITCHEN:${updated.id}`,
    });
  } else if (updated.status === 'accepted_by_kitchen' && prevStatus !== 'accepted_by_kitchen') {
    pushAndBroadcastNotification({
      restaurantId,
      eventType: 'ORDER_ACCEPTED',
      targetRole: 'waiter',
      orderId: updated.id,
      orderNumber: updated.orderNumber,
      tableNumber: updated.tableNumber,
      title: `Kitchen Accepted ${updated.orderNumber}`,
      message: `Chef accepted Table ${updated.tableNumber}${updated.estimatedPrepMinutes ? ` (${updated.estimatedPrepMinutes} min ETA)` : ''}.`,
      dedupeKey: `ORDER_ACCEPTED:kitchen:${updated.id}`,
    });
  } else if (updated.status === 'ready' && prevStatus !== 'ready') {
    const isTakeaway = updated.orderType === 'takeaway';
    const isDelivery = updated.orderType === 'delivery';
    pushAndBroadcastNotification({
      restaurantId,
      eventType: 'FOOD_READY',
      targetRole: 'customer',
      orderId: updated.id,
      orderNumber: updated.orderNumber,
      tableNumber: updated.tableNumber,
      title: isTakeaway ? 'Ready for Pickup!' : isDelivery ? 'Packed & Ready for Dispatch!' : 'Your Food Is Ready!',
      message: isTakeaway
        ? `Order ${updated.orderNumber} is ready at the pickup counter${updated.pickupPin ? ` (PIN: ${updated.pickupPin})` : ''}.`
        : isDelivery
          ? `Order ${updated.orderNumber} is packed and awaiting a delivery rider.`
          : `Order ${updated.orderNumber} for Table ${updated.tableNumber} is ready. Your waiter is collecting it now!`,
      dedupeKey: `FOOD_READY:customer:${updated.id}`,
    });
    pushAndBroadcastNotification({
      restaurantId,
      eventType: 'FOOD_READY',
      targetRole: isTakeaway || isDelivery ? 'admin' : 'waiter',
      orderId: updated.id,
      orderNumber: updated.orderNumber,
      tableNumber: updated.tableNumber,
      title: isTakeaway ? `Takeaway Ready (${updated.orderNumber})` : isDelivery ? `Delivery Ready (${updated.orderNumber})` : 'Food Ready – Collect Now!',
      message: isTakeaway
        ? `Order ${updated.orderNumber} is ready for customer pickup (PIN ${updated.pickupPin || 'N/A'}).`
        : isDelivery
          ? `Order ${updated.orderNumber} is ready to assign a rider.`
          : `Order ${updated.orderNumber} (${updated.kitchenTicketId || 'KOT'}) at Table ${updated.tableNumber} is ready at the kitchen pass.`,
      dedupeKey: `FOOD_READY:waiter:${updated.id}`,
    });
  } else if (updated.status === 'collected_by_waiter' && prevStatus !== 'collected_by_waiter') {
    pushAndBroadcastNotification({
      restaurantId,
      eventType: 'WAITER_ACKNOWLEDGED',
      targetRole: 'customer',
      orderId: updated.id,
      orderNumber: updated.orderNumber,
      tableNumber: updated.tableNumber,
      title: `On the Way (${updated.orderNumber})`,
      message: `${updated.collectedByWaiterName || 'Your waiter'} collected your food and is bringing it to Table ${updated.tableNumber}.`,
      dedupeKey: `COLLECTED_BY_WAITER:${updated.id}`,
    });
  } else if (updated.status === 'served' && prevStatus !== 'served') {
    pushAndBroadcastNotification({
      restaurantId,
      eventType: 'ORDER_SERVED',
      targetRole: 'all',
      orderId: updated.id,
      orderNumber: updated.orderNumber,
      tableNumber: updated.tableNumber,
      title: `Order Served (${updated.orderNumber})`,
      message: `Table ${updated.tableNumber} has been served by ${updated.servedByWaiterName || 'Waiter'}.`,
      dedupeKey: `ORDER_SERVED:${updated.id}`,
    });
  }
}

const orderTransitionSchema = z.object({
  restaurantId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  nextStatus: orderStatusEnum,
  reason: z.string().max(240).optional(),
  estimatedPrepMinutes: z.number().int().min(1).max(180).optional(),
  assignedWaiterId: z.string().max(128).optional(),
  assignedWaiterName: z.string().max(80).optional(),
});

function executeOrderTransition(req: Request, res: Response, forcedNextStatus?: z.infer<typeof orderStatusEnum>) {
  const orderId = req.params.orderId.trim();
  if (!orderId || !/^[a-zA-Z0-9_-]+$/.test(orderId)) {
    res.status(400).json({ error: 'Invalid orderId.' });
    return;
  }
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required to update order status.' });
    return;
  }
  const uid = verifyRbacToken(authHeader.slice(7).trim());
  const session = uid ? resolveEffectiveSession(uid) : null;
  if (!session || !session.user.active) {
    res.status(401).json({ error: 'Invalid or deactivated user session.' });
    return;
  }
  const body = forcedNextStatus
    ? { ...(req.body || {}), nextStatus: forcedNextStatus }
    : req.body;
  const parsed = orderTransitionSchema.safeParse(body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid transition payload.' });
    return;
  }
  const { restaurantId, nextStatus, reason, estimatedPrepMinutes } = parsed.data;
  if (!canAccessRestaurant(session, restaurantId)) {
    res.status(403).json({ error: 'Access denied for this restaurant.' });
    return;
  }
  const perm = isTransitionAllowedForSession(session, nextStatus);
  if (!perm.allowed) {
    logAccessAudit({
      actorUserId: session.user.id,
      actorEmail: session.user.email,
      actorRole: session.roles[0]?.name || 'User',
      restaurantId,
      action: 'access_denied',
      targetType: 'access_denied',
      targetId: orderId,
      summary: `Blocked transition to ${nextStatus} on ${orderId} (requires ${perm.requiredLabel}).`,
    });
    res.status(403).json({ error: `Permission denied for status "${nextStatus}".` });
    return;
  }

  const list = liveOrdersByRestaurant.get(restaurantId) ?? [];
  const idx = list.findIndex((o) => o.id === orderId);
  if (idx < 0) {
    res.status(404).json({ error: 'Order not found.' });
    return;
  }
  const current = list[idx];

  // Prevent duplicate kitchen forwarding & duplicate tickets
  if (nextStatus === 'sent_to_kitchen' && (current.kitchenTicketId || current.forwardedToKitchenAt || current.status === 'sent_to_kitchen')) {
    res.status(409).json({
      error: 'Order was already forwarded to the kitchen.',
      kitchenTicketId: current.kitchenTicketId,
      order: current,
    });
    return;
  }

  if (!canTransitionOrderStatus(current.status, nextStatus)) {
    res.status(409).json({
      error: `Invalid workflow transition from "${current.status}" to "${nextStatus}".`,
    });
    return;
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const actorName = session.user.name || session.user.email || 'Staff';
  const actorId = session.user.id;
  const noteSuffix = reason ? ` (${reason})` : '';

  const patch: Partial<LiveOrderPayload> = {
    status: nextStatus,
    statusHistory: [
      ...current.statusHistory,
      {
        status: nextStatus,
        at: nowIso,
        by: `${actorName}${noteSuffix}`,
        userId: actorId,
      },
    ],
  };

  if (nextStatus === 'accepted_by_waiter') {
    patch.acceptedByWaiterId = actorId;
    patch.acceptedByWaiterName = actorName;
    patch.acceptedByWaiterAt = nowIso;
    patch.waiterAcknowledgedAt = nowIso;
    patch.waiterAcknowledgedBy = actorName;
  } else if (nextStatus === 'sent_to_kitchen') {
    const ticketSuffix = crypto.randomBytes(2).toString('hex').toUpperCase();
    patch.kitchenTicketId = `KOT-${current.orderNumber.replace(/[^A-Z0-9]/gi, '').slice(-4)}-${ticketSuffix}`;
    patch.forwardedByWaiterId = actorId;
    patch.forwardedByWaiterName = actorName;
    patch.forwardedToKitchenAt = nowIso;
    patch.supplierStatus = 'received';
    patch.supplierNotifiedAt = nowIso;
  } else if (nextStatus === 'accepted_by_kitchen' || nextStatus === 'accepted') {
    patch.acceptedByKitchenId = actorId;
    patch.acceptedByKitchenName = actorName;
    patch.acceptedByKitchenAt = nowIso;
    patch.approvedAt = nowIso;
    patch.approvedBy = actorName;
    if (estimatedPrepMinutes) {
      patch.estimatedPrepMinutes = estimatedPrepMinutes;
      patch.estimatedReadyAt = nowMs + estimatedPrepMinutes * 60_000;
    }
  } else if (nextStatus === 'preparing' && !current.prepStartedAtMs) {
    patch.prepStartedAtMs = nowMs;
  } else if (nextStatus === 'ready') {
    patch.waiterNotifiedAt = nowIso;
    patch.customerNotifiedAt = nowIso;
  } else if (nextStatus === 'collected_by_waiter') {
    patch.collectedByWaiterId = actorId;
    patch.collectedByWaiterName = actorName;
    patch.collectedByWaiterAt = nowIso;
  } else if (nextStatus === 'served') {
    patch.servedAtMs = nowMs;
    patch.servedByWaiterId = actorId;
    patch.servedByWaiterName = actorName;
  } else if (nextStatus === 'completed') {
    patch.completedAtMs = nowMs;
  } else if (nextStatus === 'cancelled') {
    patch.rejectedReason = reason || 'Rejected by staff';
    patch.rejectedBy = actorName;
    patch.rejectedAt = nowIso;
  }

  const updated: LiveOrderPayload = { ...current, ...patch };
  const next = [...list];
  next[idx] = updated;
  liveOrdersByRestaurant.set(restaurantId, next);
  upsertLocalDoc('orders', updated.id, updated);
  if (isPostgresConfigured()) {
    void upsertPgDoc('orders', updated.id, updated);
    void syncOrderToPostgres(updated);
  }
  void recordOrderInCrm(updated)
    .then(() => {
      const eventMap: Record<string, 'order_accepted' | 'food_preparing' | 'food_ready' | 'order_completed'> = {
        accepted_by_kitchen: 'order_accepted',
        accepted: 'order_accepted',
        preparing: 'food_preparing',
        ready: 'food_ready',
        completed: 'order_completed',
      };
      const ev = eventMap[updated.status];
      if (ev && updated.status !== current.status) {
        return dispatchOrderLifecycleWhatsapp({
          restaurantId: updated.restaurantId,
          orderId: updated.id,
          orderNumber: updated.orderNumber,
          customerName: updated.customerName,
          customerPhone: updated.customerPhone,
          customerCountryCode: updated.customerCountryCode,
          customerWhatsapp: updated.customerWhatsapp,
          whatsappUpdatesConsent: updated.whatsappUpdatesConsent,
          totalAmount: updated.totalAmount,
          estimatedPrepMinutes: updated.estimatedPrepMinutes,
          waiterName: updated.assignedWaiterName,
          eventKey: ev,
        });
      }
      return undefined;
    })
    .catch((err) => console.warn('[crm] Order transition sync error:', err));
  const syncedSess = syncOrderIntoTableRound(updated as unknown as OrderRecord);
  if (syncedSess) {
    broadcastRealtimeWsEvent(restaurantId, 'session:updated', syncedSess);
  }
  broadcastOrderEvent(restaurantId, 'order:updated', updated);
  routeOrderTransitionNotifications(restaurantId, current.status, updated);

  res.json({ order: updated, ...(syncedSess ? { session: syncedSess } : {}) });
}

app.post('/api/orders/live/:orderId/transition', (req, res) => {
  executeOrderTransition(req, res);
});

app.post('/api/orders/live/:orderId/forward', (req, res) => {
  executeOrderTransition(req, res, 'sent_to_kitchen');
});

app.patch('/api/orders/live/:orderId', (req, res) => {
  const orderId = req.params.orderId.trim();
  if (!orderId || !/^[a-zA-Z0-9_-]+$/.test(orderId)) {
    res.status(400).json({ error: 'Invalid orderId.' });
    return;
  }
  const parsed = liveOrderPatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid order update payload.' });
    return;
  }
  // Server-side RBAC enforcement: require Bearer session for status mutations & validate any provided token
  const authHeader = req.headers.authorization;
  let activeSession: ReturnType<typeof resolveEffectiveSession> = null;
  if (!authHeader?.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required to update live orders.' });
    return;
  }
  if (authHeader?.startsWith('Bearer ')) {
    const uid = verifyRbacToken(authHeader.slice(7).trim());
    const session = uid ? resolveEffectiveSession(uid) : null;
    if (!session || !session.user.active) {
      res.status(401).json({ error: 'Invalid or deactivated user session.' });
      return;
    }
    activeSession = session;
    if (!canAccessRestaurant(session, parsed.data.restaurantId)) {
      res.status(403).json({ error: 'Access denied for this restaurant.' });
      return;
    }
    if (parsed.data.status) {
      const perm = isTransitionAllowedForSession(session, parsed.data.status);
      if (!perm.allowed) {
        logAccessAudit({
          actorUserId: session.user.id,
          actorEmail: session.user.email,
          actorRole: session.roles[0]?.name || 'User',
          restaurantId: parsed.data.restaurantId,
          action: 'access_denied',
          targetType: 'access_denied',
          targetId: orderId,
          summary: `Blocked PATCH /api/orders/live/${orderId} -> ${parsed.data.status} (requires ${perm.requiredLabel}).`,
        });
        res.status(403).json({
          error: `Access denied: missing permission ${perm.requiredLabel}.`,
        });
        return;
      }
    } else {
      const allowed =
        checkPermission(session, 'order_management', 'edit') ||
        checkPermission(session, 'kitchen_display', 'edit') ||
        checkPermission(session, 'waiter_dashboard', 'edit');
      if (!allowed) {
        res.status(403).json({ error: 'Access denied: missing order edit permission.' });
        return;
      }
    }
  }
  const { restaurantId, order: fallbackOrder, ...rawPatch } = parsed.data;
  const patch: Record<string, unknown> = { ...rawPatch };
  if (patch.prepPausedAtMs === null) {
    patch.prepPausedAtMs = undefined;
  }
  const list = liveOrdersByRestaurant.get(restaurantId) ?? [];
  const existingIdx = list.findIndex((o) => o.id === orderId);
  const existingOrder = existingIdx >= 0 ? list[existingIdx] : fallbackOrder;
  const prevStatus = existingOrder?.status;
  const prevDeliveryStatus = existingOrder?.deliveryStatus;
  const prevTakeawayStatus = existingOrder?.takeawayStatus;
  const prevPaymentStatus = existingOrder?.paymentStatus;
  const prevEta = existingOrder?.estimatedPrepMinutes;

  if (existingOrder && parsed.data.status && parsed.data.status !== prevStatus) {
    if (!canTransitionOrderStatus(existingOrder.status, parsed.data.status)) {
      res.status(409).json({
        error: `Invalid order status transition from "${existingOrder.status}" to "${parsed.data.status}".`,
      });
      return;
    }
    if (
      parsed.data.status === 'sent_to_kitchen' &&
      (existingOrder.kitchenTicketId || existingOrder.forwardedToKitchenAt)
    ) {
      res.status(409).json({
        error: 'Order was already forwarded to the kitchen.',
        kitchenTicketId: existingOrder.kitchenTicketId,
      });
      return;
    }
    if (parsed.data.status === 'sent_to_kitchen' && !patch.kitchenTicketId) {
      const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
      patch.kitchenTicketId = `KOT-${existingOrder.orderNumber.replace(/[^A-Z0-9]/gi, '').slice(-4)}-${suffix}`;
      patch.forwardedToKitchenAt = patch.forwardedToKitchenAt || new Date().toISOString();
      if (activeSession) {
        patch.forwardedByWaiterId = activeSession.user.id;
        patch.forwardedByWaiterName = activeSession.user.name || activeSession.user.email;
      }
    }
  }

  let updated: LiveOrderPayload | null = null;
  if (existingIdx >= 0) {
    updated = { ...list[existingIdx], ...(patch as Partial<LiveOrderPayload>) };
    const next = [...list];
    next[existingIdx] = updated;
    liveOrdersByRestaurant.set(restaurantId, next);
  } else if (fallbackOrder && fallbackOrder.id === orderId) {
    updated = { ...fallbackOrder, ...(patch as Partial<LiveOrderPayload>) };
    liveOrdersByRestaurant.set(
      restaurantId,
      [updated, ...list].slice(0, MAX_LIVE_ORDERS_PER_TENANT),
    );
  }

  if (!updated) {
    res.status(404).json({ error: 'Order not found in live queue.' });
    return;
  }

  upsertLocalDoc('orders', updated.id, updated);
  if (isPostgresConfigured()) {
    void upsertPgDoc('orders', updated.id, updated);
    void syncOrderToPostgres(updated);
  }
  void recordOrderInCrm(updated)
    .then(() => {
      const eventMap: Record<string, 'order_accepted' | 'food_preparing' | 'food_ready' | 'order_completed'> = {
        accepted_by_kitchen: 'order_accepted',
        accepted: 'order_accepted',
        preparing: 'food_preparing',
        ready: 'food_ready',
        completed: 'order_completed',
      };
      const ev = eventMap[updated.status];
      const baseParams = {
        restaurantId: updated.restaurantId,
        orderId: updated.id,
        orderNumber: updated.orderNumber,
        orderType: updated.orderType,
        customerName: updated.customerName,
        customerPhone: updated.customerPhone,
        customerCountryCode: updated.customerCountryCode,
        customerWhatsapp: updated.customerWhatsapp,
        whatsappUpdatesConsent: updated.whatsappUpdatesConsent,
        totalAmount: updated.totalAmount,
        estimatedPrepMinutes: updated.estimatedPrepMinutes,
        waiterName: updated.assignedWaiterName,
        driverName: updated.assignedDriver,
        pickupPin: updated.pickupPin,
        pickupSlot: updated.pickupSlot,
      };
      const tasks: Promise<void>[] = [];
      if (updated.orderType === 'takeaway' && updated.status === 'ready' && prevStatus !== 'ready') {
        tasks.push(dispatchOrderLifecycleWhatsapp({ ...baseParams, eventKey: 'takeaway_ready_for_pickup' }));
      } else if (ev && updated.status !== prevStatus) {
        tasks.push(dispatchOrderLifecycleWhatsapp({ ...baseParams, eventKey: ev }));
      }
      if (updated.deliveryStatus === 'out_for_delivery' && prevDeliveryStatus !== 'out_for_delivery') {
        tasks.push(dispatchOrderLifecycleWhatsapp({ ...baseParams, eventKey: 'delivery_out_for_delivery' }));
      }
      if (updated.deliveryStatus === 'delivered' && prevDeliveryStatus !== 'delivered') {
        tasks.push(dispatchOrderLifecycleWhatsapp({ ...baseParams, eventKey: 'delivery_delivered' }));
      }
      if (updated.takeawayStatus === 'ready_for_pickup' && prevTakeawayStatus !== 'ready_for_pickup' && updated.status !== 'ready') {
        tasks.push(dispatchOrderLifecycleWhatsapp({ ...baseParams, eventKey: 'takeaway_ready_for_pickup' }));
      }
      if (updated.takeawayStatus === 'picked_up' && prevTakeawayStatus !== 'picked_up') {
        tasks.push(dispatchOrderLifecycleWhatsapp({ ...baseParams, eventKey: 'takeaway_picked_up' }));
      }
      if (updated.paymentStatus === 'paid' && prevPaymentStatus !== 'paid') {
        tasks.push(dispatchOrderLifecycleWhatsapp({ ...baseParams, eventKey: 'payment_confirmed' }));
      }
      if (
        updated.estimatedPrepMinutes &&
        prevEta &&
        updated.estimatedPrepMinutes !== prevEta
      ) {
        tasks.push(dispatchOrderLifecycleWhatsapp({ ...baseParams, eventKey: 'prep_time_updated' }));
      }
      return tasks.length > 0 ? Promise.all(tasks) : undefined;
    })
    .catch((err) => console.warn('[crm] Order patch sync error:', err));
  const syncedSess = syncOrderIntoTableRound(updated as unknown as OrderRecord);
  if (syncedSess) {
    broadcastRealtimeWsEvent(restaurantId, 'session:updated', syncedSess);
  }
  broadcastOrderEvent(restaurantId, 'order:updated', updated);
  routeOrderTransitionNotifications(restaurantId, prevStatus, updated);

  res.json({ order: updated, ...(syncedSess ? { session: syncedSess } : {}) });
});

const verifyPickupSchema = z.object({
  restaurantId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  pin: z.string().trim().regex(/^\d{6}$/, 'Pickup PIN must be a 6-digit number.'),
  markCompleted: z.boolean().optional(),
});

app.post('/api/orders/live/:orderId/verify-pickup', (req, res) => {
  const orderId = req.params.orderId.trim();
  if (!orderId || !/^[a-zA-Z0-9_-]+$/.test(orderId)) {
    res.status(400).json({ error: 'Invalid orderId.' });
    return;
  }
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required to verify takeaway pickup.' });
    return;
  }
  const uid = verifyRbacToken(authHeader.slice(7).trim());
  const session = uid ? resolveEffectiveSession(uid) : null;
  if (!session || !session.user.active) {
    res.status(401).json({ error: 'Invalid or deactivated user session.' });
    return;
  }
  const parsed = verifyPickupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Valid restaurantId and 6-digit pickup PIN are required.' });
    return;
  }
  if (!canAccessRestaurant(session, parsed.data.restaurantId)) {
    res.status(403).json({ error: 'Access denied for this restaurant.' });
    return;
  }
  const roleKeys = session.roles.map((r) => `${r.id} ${r.name}`.toLowerCase());
  const allowed =
    session.isSuperAdmin ||
    roleKeys.some((k) => /(admin|owner|manager|cashier|counter|pos|waiter)/.test(k)) ||
    checkPermission(session, 'order_management', 'edit') ||
    checkPermission(session, 'payments', 'create');
  if (!allowed) {
    res.status(403).json({ error: 'Permission denied to verify pickup PIN.' });
    return;
  }

  const list = liveOrdersByRestaurant.get(parsed.data.restaurantId) ?? [];
  const idx = list.findIndex((o) => o.id === orderId);
  if (idx < 0) {
    res.status(404).json({ error: 'Order not found.' });
    return;
  }
  const current = list[idx];
  if (current.orderType !== 'takeaway') {
    res.status(400).json({ error: 'Pickup PIN verification is only for Takeaway orders.' });
    return;
  }
  if (!current.pickupPin || current.pickupPin.length !== 6) {
    res.status(400).json({ error: 'This order does not have a pickup PIN configured.' });
    return;
  }
  const expectedBuf = Buffer.from(current.pickupPin, 'utf8');
  const providedBuf = Buffer.from(parsed.data.pin, 'utf8');
  if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    res.status(400).json({ error: 'Incorrect pickup PIN. Please verify the customer QR or 6-digit code.' });
    return;
  }

  const nowIso = new Date().toISOString();
  const nowMs = Date.now();
  const actorName = session.user.name || session.user.email || 'Cashier';
  const nextStatus = parsed.data.markCompleted ? 'completed' : 'handed_over';
  const nextTakeawayStatus = parsed.data.markCompleted ? 'completed' : 'picked_up';
  const updated: LiveOrderPayload = {
    ...current,
    status: nextStatus,
    takeawayStatus: nextTakeawayStatus,
    pickupVerifiedAt: nowIso,
    pickupVerifiedBy: actorName,
    actualHandoverAtMs: nowMs,
    pickedUpAtMs: nowMs,
    completedAtMs: parsed.data.markCompleted ? nowMs : current.completedAtMs,
    statusHistory: [
      ...current.statusHistory,
      {
        status: nextStatus,
        at: nowIso,
        by: `Pickup PIN verified by ${actorName}`,
        userId: session.user.id,
      },
    ],
  };
  const next = [...list];
  next[idx] = updated;
  liveOrdersByRestaurant.set(parsed.data.restaurantId, next);
  upsertLocalDoc('orders', updated.id, updated);
  if (isPostgresConfigured()) {
    void upsertPgDoc('orders', updated.id, updated);
    void syncOrderToPostgres(updated);
  }
  broadcastOrderEvent(parsed.data.restaurantId, 'order:updated', updated);
  void dispatchOrderLifecycleWhatsapp({
    restaurantId: updated.restaurantId,
    orderId: updated.id,
    orderNumber: updated.orderNumber,
    orderType: 'takeaway',
    customerName: updated.customerName,
    customerPhone: updated.customerPhone,
    customerCountryCode: updated.customerCountryCode,
    customerWhatsapp: updated.customerWhatsapp,
    whatsappUpdatesConsent: updated.whatsappUpdatesConsent,
    totalAmount: updated.totalAmount,
    pickupPin: updated.pickupPin,
    pickupSlot: updated.pickupSlot,
    eventKey: 'takeaway_picked_up',
  }).catch((err) => console.warn('[whatsapp] Pickup completed send error:', err));

  res.json({ order: updated, verified: true });
});

app.get('/api/reports/fulfillment', (req, res) => {
  const session = getAuthenticatedRbac(req);
  if (!session || !session.user.active) {
    res.status(401).json({ error: 'Authentication required to access fulfillment reports.' });
    return;
  }
  const restaurantId = typeof req.query.restaurantId === 'string' ? req.query.restaurantId.trim() : '';
  if (!restaurantId || !/^[a-zA-Z0-9_-]+$/.test(restaurantId)) {
    res.status(400).json({ error: 'Valid restaurantId query parameter is required.' });
    return;
  }
  if (!canAccessRestaurant(session, restaurantId)) {
    res.status(403).json({ error: 'Access denied for this restaurant.' });
    return;
  }
  const orders = (liveOrdersByRestaurant.get(restaurantId) ?? []) as OrderRecord[];
  const branches = listLocalDocs<Branch>('branches').filter((b) => b.restaurantId === restaurantId);
  res.json({ report: buildFulfillmentAnalyticsReport(orders, branches) });
});

app.get('/api/orders/stream', (req, res) => {
  const restaurantId = typeof req.query.restaurantId === 'string' ? req.query.restaurantId.trim() : '';
  const streamRole = typeof req.query.role === 'string' ? req.query.role.trim().toLowerCase() : '';
  if (!restaurantId || !/^[a-zA-Z0-9_-]+$/.test(restaurantId)) {
    res.status(400).json({ error: 'Valid restaurantId query parameter is required.' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let clients = sseClientsByRestaurant.get(restaurantId);
  if (!clients) {
    clients = new Set();
    sseClientsByRestaurant.set(restaurantId, clients);
  }
  const clientEntry: SseClientEntry = { res, role: streamRole };
  clients.add(clientEntry);

  const visibleCount =
    streamRole === 'kitchen'
      ? (liveOrdersByRestaurant.get(restaurantId) ?? []).filter((o) => isOrderVisibleToKitchen(o)).length
      : (liveOrdersByRestaurant.get(restaurantId) ?? []).length;

  res.write(
    `event: connected\ndata: ${JSON.stringify({
      ok: true,
      count: visibleCount,
    })}\n\n`,
  );

  const keepAlive = setInterval(() => {
    try {
      res.write(': keepalive\n\n');
    } catch {
      clearInterval(keepAlive);
    }
  }, 25_000);

  req.on('close', () => {
    clearInterval(keepAlive);
    const set = sseClientsByRestaurant.get(restaurantId);
    if (set) {
      set.delete(clientEntry);
      if (set.size === 0) {
        sseClientsByRestaurant.delete(restaurantId);
      }
    }
  });
});

// ---------- Gemini AI Endpoints (Server-Side) ----------
const voiceMenuItemSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(120),
  price: z.number().min(0).max(100_000),
  isVeg: z.boolean(),
});

const voiceOrderSchema = z.object({
  transcript: z.string().min(1).max(500),
  language: z.enum(['en', 'ml', 'hi', 'ar']).default('en'),
  vegOnly: z.boolean().optional(),
  speakReply: z.boolean().optional(),
  menu: z.array(voiceMenuItemSchema).min(1).max(120),
});

app.post('/api/ai/voice-order', async (req, res) => {
  const parsed = voiceOrderSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid voice order input.' });
    return;
  }
  try {
    const result = await generateVoiceOrderParse({
      transcript: parsed.data.transcript,
      language: parsed.data.language,
      vegOnly: parsed.data.vegOnly,
      menu: parsed.data.menu,
    });
    let audioWavBase64: string | null = null;
    if (parsed.data.speakReply && result.reply) {
      audioWavBase64 = await synthesizeVoiceReply({
        text: result.reply,
        language: parsed.data.language,
      }).catch(() => null);
    }
    res.json({ ...result, transcript: parsed.data.transcript, audioWavBase64 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'AI voice parser unavailable.';
    res.status(502).json({ error: msg });
  }
});

const voiceAudioSchema = z.object({
  audioBase64: z.string().min(32).max(6_500_000),
  mimeType: z.string().min(3).max(80).default('audio/webm'),
  language: z.enum(['en', 'ml', 'hi', 'ar']).default('en'),
  vegOnly: z.boolean().optional(),
  speakReply: z.boolean().optional(),
  menu: z.array(voiceMenuItemSchema).min(1).max(120),
});

app.post('/api/ai/voice-audio', async (req, res) => {
  const parsed = voiceAudioSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid audio recording payload.' });
    return;
  }
  try {
    const transcript = await transcribeVoiceAudio({
      audioBase64: parsed.data.audioBase64,
      mimeType: parsed.data.mimeType,
      language: parsed.data.language,
    });
    if (!transcript) {
      res.status(422).json({ error: 'No speech detected in that recording. Please speak closer to the mic and try again.' });
      return;
    }
    const result = await generateVoiceOrderParse({
      transcript,
      language: parsed.data.language,
      vegOnly: parsed.data.vegOnly,
      menu: parsed.data.menu,
    });
    let audioWavBase64: string | null = null;
    if (parsed.data.speakReply && result.reply) {
      audioWavBase64 = await synthesizeVoiceReply({
        text: result.reply,
        language: parsed.data.language,
      }).catch(() => null);
    }
    res.json({ ...result, transcript, audioWavBase64 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Voice transcription failed.';
    res.status(502).json({ error: msg });
  }
});

const voiceTtsSchema = z.object({
  text: z.string().min(1).max(320),
  language: z.enum(['en', 'ml', 'hi', 'ar']).default('en'),
});

app.post('/api/ai/voice-tts', async (req, res) => {
  const parsed = voiceTtsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid text for speech reply.' });
    return;
  }
  try {
    const audioWavBase64 = await synthesizeVoiceReply(parsed.data);
    if (!audioWavBase64) {
      res.status(502).json({ error: 'Could not synthesize spoken confirmation.' });
      return;
    }
    res.json({ audioWavBase64 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Spoken confirmation unavailable.';
    res.status(502).json({ error: msg });
  }
});

const recSchema = z.object({
  menu: z
    .array(
      z.object({
        id: z.string().min(1).max(128),
        name: z.string().min(1).max(120),
        category: z.string().max(80).optional(),
        price: z.number().min(0).max(100_000),
        isVeg: z.boolean(),
        description: z.string().max(240).optional(),
      }),
    )
    .min(1)
    .max(120),
  cartNames: z.array(z.string().max(120)).max(40).default([]),
  vegOnly: z.boolean().default(false),
  previousOrders: z.array(z.string().max(120)).max(30).optional(),
  mode: z.enum(['discover', 'upsell']).default('discover'),
});

app.post('/api/ai/recommendations', async (req, res) => {
  const parsed = recSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid recommendation payload.' });
    return;
  }
  const hasGeminiKey = Boolean(process.env.GEMINI_API_KEY?.trim());
  if (!hasGeminiKey) {
    const cartLower = new Set(parsed.data.cartNames.map((n) => n.toLowerCase()));
    const pastLower = new Set((parsed.data.previousOrders || []).map((n) => n.toLowerCase()));
    const candidates = parsed.data.menu
      .filter((item) => !cartLower.has(item.name.toLowerCase()))
      .filter((item) => (parsed.data.vegOnly ? item.isVeg : true))
      .sort((a, b) => {
        const aBoost = pastLower.has(a.name.toLowerCase()) ? 1 : 0;
        const bBoost = pastLower.has(b.name.toLowerCase()) ? 1 : 0;
        return bBoost - aBoost || a.price - b.price;
      })
      .slice(0, 3);
    res.json({
      headline:
        parsed.data.mode === 'upsell' ? 'Popular Pairings From This Menu' : 'Chef Picks From This Menu',
      recommendations: candidates.map((item) => ({
        productId: item.id,
        name: item.name,
        reason:
          parsed.data.mode === 'upsell'
            ? `Pairs well with your current selection (${item.isVeg ? 'Veg' : 'Non-Veg'}).`
            : pastLower.has(item.name.toLowerCase())
              ? 'Previously ordered at this restaurant.'
              : `Popular ${item.isVeg ? 'vegetarian' : 'signature'} option on the menu.`,
        tag: pastLower.has(item.name.toLowerCase()) ? 'Reorder' : item.isVeg ? 'Veg Pick' : 'Popular',
      })),
      providerMode: 'local_analytics',
    });
    return;
  }
  try {
    const result = await generateFoodRecommendations(parsed.data);
    res.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'AI recommendations unavailable.';
    res.status(502).json({ error: msg });
  }
});

const assistantSchema = z.object({
  question: z.string().min(2).max(800),
  context: z.record(z.string(), z.unknown()).default({}),
});

app.post('/api/ai/assistant', async (req, res) => {
  const clientIp = req.ip || 'unknown';
  if (!checkAiRateLimit(`assistant:${clientIp}`, 25)) {
    res.status(429).json({ error: 'Rate limit exceeded. Please wait a moment and try again.' });
    return;
  }
  const parsed = assistantSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please provide a valid question.' });
    return;
  }
  const safeQ = sanitizePromptInput(parsed.data.question, 800);
  try {
    const result = await askRestaurantAssistant({
      question: safeQ.clean,
      context: parsed.data.context,
    });
    res.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'AI assistant unavailable.';
    res.status(502).json({ error: msg });
  }
});

const insightsSchema = z.object({
  type: z.enum(['forecast', 'menu_optimization', 'discounts', 'social_media']),
  context: z.record(z.string(), z.unknown()).default({}),
});

app.post('/api/ai/insights', async (req, res) => {
  const clientIp = req.ip || 'unknown';
  if (!checkAiRateLimit(`insights:${clientIp}`, 20)) {
    res.status(429).json({ error: 'Rate limit exceeded. Please wait a moment and try again.' });
    return;
  }
  const parsed = insightsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid insights request.' });
    return;
  }
  try {
    const result = await generateRestaurantInsights(parsed.data);
    res.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'AI insights engine unavailable.';
    res.status(502).json({ error: msg });
  }
});

const sentimentSchema = z.object({
  reviews: z
    .array(
      z.object({
        id: z.string().min(1).max(64),
        customerName: z.string().max(80),
        rating: z.number().min(1).max(5),
        comment: z.string().min(1).max(500),
      }),
    )
    .min(1)
    .max(50),
});

app.post('/api/ai/sentiment', async (req, res) => {
  const clientIp = req.ip || 'unknown';
  if (!checkAiRateLimit(`sentiment:${clientIp}`, 20)) {
    res.status(429).json({ error: 'Rate limit exceeded. Please wait a moment and try again.' });
    return;
  }
  const parsed = sentimentSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid review sentiment payload.' });
    return;
  }
  const sanitizedReviews = parsed.data.reviews.map((r) => ({
    ...r,
    comment: sanitizePromptInput(r.comment, 500).clean,
  }));
  try {
    const result = await analyzeCustomerSentiment({ reviews: sanitizedReviews });
    res.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'AI sentiment analysis unavailable.';
    res.status(502).json({ error: msg });
  }
});

// ---------- Gemini Decisions API, Search/Maps Grounding, Multi-Turn Chat & Audio Transcribe ----------
const decisionSchema = z.object({
  preset: z.enum(['review_triage', 'order_priority', 'custom']),
  inputText: z.string().min(2).max(4000),
  customQuestions: z
    .array(
      z.union([
        z.object({
          key: z.string().min(1).max(64),
          type: z.literal('noul'),
          instructions: z.string().min(3).max(400),
          criteria: z
            .object({
              true_description: z.string().max(240).optional(),
              false_description: z.string().max(240).optional(),
            })
            .optional(),
        }),
        z.object({
          key: z.string().min(1).max(64),
          type: z.literal('choice'),
          instructions: z.string().min(3).max(400),
          criteria: z.record(z.string(), z.string().max(240)),
        }),
        z.object({
          key: z.string().min(1).max(64),
          type: z.literal('score'),
          instructions: z.string().min(3).max(400),
          criteria: z.array(z.string().min(1).max(240)).min(2).max(10),
        }),
      ]),
    )
    .max(12)
    .optional(),
});

app.post('/api/ai/decision', async (req, res) => {
  const clientIp = req.ip || 'unknown';
  if (!checkAiRateLimit(`decision:${clientIp}`, 25)) {
    res.status(429).json({ error: 'Rate limit exceeded. Please wait a moment and try again.' });
    return;
  }
  const parsed = decisionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid decision evaluation payload.' });
    return;
  }
  const safeInput = sanitizePromptInput(parsed.data.inputText, 4000);
  try {
    const result = await evaluateRestaurantDecision({
      preset: parsed.data.preset,
      inputText: safeInput.clean,
      customQuestions: parsed.data.customQuestions,
    });
    res.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Decisions API call failed.';
    res.status(502).json({ error: msg });
  }
});

const groundedQuerySchema = z.object({
  mode: z.enum(['search', 'maps']),
  query: z.string().min(2).max(600),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  restaurantContext: z.string().max(400).optional(),
});

app.post('/api/ai/grounded-query', async (req, res) => {
  const clientIp = req.ip || 'unknown';
  if (!checkAiRateLimit(`grounded:${clientIp}`, 20)) {
    res.status(429).json({ error: 'Rate limit exceeded. Please wait a moment and try again.' });
    return;
  }
  const parsed = groundedQuerySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid Search/Maps query payload.' });
    return;
  }
  const safeQuery = sanitizePromptInput(parsed.data.query, 600);
  try {
    const result = await runGroundedIntelligence({
      mode: parsed.data.mode,
      query: safeQuery.clean,
      latitude: parsed.data.latitude,
      longitude: parsed.data.longitude,
      restaurantContext: parsed.data.restaurantContext,
    });
    res.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Grounded intelligence query failed.';
    res.status(502).json({ error: msg });
  }
});

const multiTurnChatSchema = z.object({
  sessionId: z.string().max(120).optional(),
  model: z.enum(['gemini-helium', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite']).default('gemini-helium'),
  thinkingLevel: z.enum(['minimal', 'low', 'medium', 'high', 'xhigh']).optional(),
  message: z.string().min(1).max(3000),
  persona: z.string().max(240).optional(),
  restaurantContext: z.string().max(2000).optional(),
});

app.post('/api/ai/chat', async (req, res) => {
  const clientIp = req.ip || 'unknown';
  if (!checkAiRateLimit(`chat:${clientIp}`, 35)) {
    res.status(429).json({ error: 'Rate limit exceeded. Please wait a moment and try again.' });
    return;
  }
  const parsed = multiTurnChatSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid chat message payload.' });
    return;
  }
  const sessionCtx = resolveOptionalAiSession(req);
  const ownerKey = sessionCtx.authenticated ? `user:${sessionCtx.userId}` : `ip:${clientIp}`;
  const safeMsg = sanitizePromptInput(parsed.data.message, 3000);
  const sysParts = [
    parsed.data.persona ||
      'You are DineFlow Restaurant AI Copilot. Give concise, practical, accurate hospitality and restaurant operations guidance using Markdown where helpful.',
    parsed.data.restaurantContext ? `Workspace Context: ${parsed.data.restaurantContext}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const writeSse = (event: string, data: Record<string, unknown>) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  try {
    const out = await streamMultiTurnChat({
      sessionId: parsed.data.sessionId,
      ownerKey,
      model: parsed.data.model,
      thinkingLevel: parsed.data.thinkingLevel,
      message: safeMsg.clean,
      systemInstruction: sysParts,
      onDelta: (text) => writeSse('delta', { text }),
    });
    writeSse('done', { sessionId: out.sessionId, modelUsed: out.modelUsed });
    res.end();
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Chat stream failed.';
    writeSse('error', { error: msg });
    res.end();
  }
});

const transcribeFileSchema = z.object({
  audioBase64: z.string().min(32).max(6_500_000),
  mimeType: z.string().min(3).max(80).default('audio/webm'),
  languageHint: z.string().max(60).optional(),
  includeActionSummary: z.boolean().optional(),
});

app.post('/api/ai/transcribe-file', async (req, res) => {
  const clientIp = req.ip || 'unknown';
  if (!checkAiRateLimit(`transcribe:${clientIp}`, 15)) {
    res.status(429).json({ error: 'Rate limit exceeded. Please wait a moment and try again.' });
    return;
  }
  const parsed = transcribeFileSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid audio file payload (max ~4.8MB).' });
    return;
  }
  try {
    const result = await transcribeGeneralAudio(parsed.data);
    res.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Audio transcription failed.';
    res.status(502).json({ error: msg });
  }
});

// ---------- Central AI Agent Orchestrator Routes (RBAC + Isolated + Logged) ----------
function resolveOptionalAiSession(req: Request): {
  authenticated: boolean;
  userId: string;
  role: string;
  orgIds: string[];
  isSuperAdmin: boolean;
  session: ReturnType<typeof resolveEffectiveSession> | null;
} {
  const authHeader = req.headers.authorization;
  const bearer =
    typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : '';
  const userId = bearer ? verifyRbacToken(bearer) : null;
  if (!userId) {
    return {
      authenticated: false,
      userId: 'anonymous',
      role: 'customer',
      orgIds: [],
      isSuperAdmin: false,
      session: null,
    };
  }
  const session = resolveEffectiveSession(userId);
  if (!session) {
    return {
      authenticated: false,
      userId: 'anonymous',
      role: 'customer',
      orgIds: [],
      isSuperAdmin: false,
      session: null,
    };
  }
  const primaryRole = session.isSuperAdmin
    ? 'admin'
    : session.roles[0]?.name?.toLowerCase() || session.roles[0]?.id?.toLowerCase() || 'manager';
  const orgIds = Array.from(new Set(session.branchAssignments.map((b) => b.restaurantId)));
  return {
    authenticated: true,
    userId: session.user.id,
    role: primaryRole,
    orgIds,
    isSuperAdmin: session.isSuperAdmin,
    session,
  };
}

function requireOrchestratorStaff(
  req: Request,
  res: Response,
  allowedAgentKey: Parameters<typeof isAgentAllowedForRole>[0],
) {
  const ctx = resolveOptionalAiSession(req);
  if (!ctx.authenticated || !ctx.session) {
    res.status(401).json({ error: 'Staff sign-in required for this AI agent.' });
    return null;
  }
  if (!isAgentAllowedForRole(allowedAgentKey, ctx.role) && !ctx.isSuperAdmin) {
    res.status(403).json({ error: `Your role (${ctx.role}) cannot access ${allowedAgentKey}.` });
    return null;
  }
  return ctx;
}

app.get('/api/ai/agents/registry', (req, res) => {
  const ctx = resolveOptionalAiSession(req);
  if (!ctx.authenticated) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  res.json({
    agents: AI_AGENT_REGISTRY,
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
    actorRole: ctx.role,
  });
});

app.get('/api/ai/agents/logs', (req, res) => {
  const ctx = requireOrchestratorStaff(req, res, 'restaurant_manager');
  if (!ctx || !ctx.session) return;
  const reqOrg = typeof req.query.orgId === 'string' && req.query.orgId.trim() ? req.query.orgId.trim() : 'all';
  if (reqOrg !== 'all' && !canAccessRestaurant(ctx.session, reqOrg)) {
    res.status(403).json({ error: 'Access denied for this organization.' });
    return;
  }
  const effectiveOrg = ctx.isSuperAdmin ? reqOrg : ctx.orgIds[0] || reqOrg;
  res.json({
    logs: listAiExecutionLogs(100, effectiveOrg),
    usage: getAiUsageSummary(effectiveOrg),
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
  });
});

const customerAssistantSchema = z.object({
  query: z.string().min(1).max(320),
  language: z.enum(['en', 'ml', 'ar']).default('en'),
  vegOnly: z.boolean().default(false),
  orgId: z.string().max(120).default('all'),
  branchId: z.string().max(120).default('all'),
  products: z
    .array(
      z.object({
        id: z.string().min(1).max(128),
        name: z.string().min(1).max(120),
        description: z.string().max(320).optional(),
        ingredients: z.array(z.string().max(60)).max(30).optional(),
        allergens: z.array(z.string().max(60)).max(20).optional(),
        station: z.enum(['grill', 'fry', 'main', 'beverage', 'dessert']).optional(),
        price: z.number().min(0).max(100_000),
        discountPrice: z.number().min(0).max(100_000).optional(),
        isVeg: z.boolean(),
        available: z.boolean(),
        prepMinutes: z.number().min(1).max(180).default(15),
      }),
    )
    .max(150),
  trackedOrder: z
    .object({
      orderNumber: z.string().max(40),
      status: z.string().max(30),
      estimatedPrepMinutes: z.number().optional(),
    })
    .nullable()
    .optional(),
});

app.post('/api/ai/agents/customer-assistant', async (req, res) => {
  const clientIp = req.ip || 'unknown';
  if (!checkAiRateLimit(`customer-agent:${clientIp}`, 35)) {
    res.status(429).json({ error: 'Too many requests. Please wait a moment.' });
    return;
  }
  const parsed = customerAssistantSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid assistant query.' });
    return;
  }
  const safeQ = sanitizePromptInput(parsed.data.query, 320);
  const products = parsed.data.products.map((p) => ({
    ...p,
    restaurantId: parsed.data.orgId,
    categoryId: 'menu',
    variants: [],
    addons: [],
    sortOrder: 0,
  })) as MenuProduct[];

  const tracked = parsed.data.trackedOrder
    ? ({
        orderNumber: parsed.data.trackedOrder.orderNumber,
        status: parsed.data.trackedOrder.status,
        estimatedPrepMinutes: parsed.data.trackedOrder.estimatedPrepMinutes,
      } as OrderRecord)
    : null;

  try {
    const result = await runOrchestratedAgentTask({
      agentKey: 'customer_agent',
      orgId: parsed.data.orgId,
      branchId: parsed.data.branchId,
      actorId: `guest:${clientIp}`,
      actorRole: 'customer',
      preferGemini: false,
      fallbackResult: () =>
        matchCustomerMenuQuery({
          query: safeQ.clean,
          language: parsed.data.language,
          vegOnly: parsed.data.vegOnly,
          products,
          trackedOrder: tracked,
        }),
    });
    res.json({
      ...result.data,
      providerMode: result.providerMode,
      note: result.note,
      injectionBlocked: safeQ.flagged,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Assistant error.' });
  }
});

const managerBriefSchema = z.object({
  orgId: z.string().max(120).default('all'),
  branchId: z.string().max(120).default('all'),
  orders: z.array(z.record(z.string(), z.unknown())).max(500).default([]),
  products: z.array(z.record(z.string(), z.unknown())).max(300).default([]),
  advanced: z.record(z.string(), z.unknown()).default({}),
});

app.post('/api/ai/agents/manager-brief', async (req, res) => {
  const ctx = requireOrchestratorStaff(req, res, 'restaurant_manager');
  if (!ctx || !ctx.session) return;
  if (!checkAiRateLimit(`manager-agent:${ctx.userId}`, 15)) {
    res.status(429).json({ error: 'Rate limit exceeded.' });
    return;
  }
  const parsed = managerBriefSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid manager brief request.' });
    return;
  }
  if (parsed.data.orgId !== 'all' && !canAccessRestaurant(ctx.session, parsed.data.orgId)) {
    res.status(403).json({ error: 'Access denied for this organization.' });
    return;
  }
  const orders = parsed.data.orders as unknown as OrderRecord[];
  const products = parsed.data.products as unknown as MenuProduct[];
  const adv = parsed.data.advanced as unknown as AdvancedState;
  const safeAdvanced: AdvancedState = {
    suppliers: Array.isArray(adv?.suppliers) ? adv.suppliers : [],
    ingredients: Array.isArray(adv?.ingredients) ? adv.ingredients : [],
    recipes: Array.isArray(adv?.recipes) ? adv.recipes : [],
    purchaseOrders: Array.isArray(adv?.purchaseOrders) ? adv.purchaseOrders : [],
    stockTransfers: Array.isArray(adv?.stockTransfers) ? adv.stockTransfers : [],
    wasteLogs: Array.isArray(adv?.wasteLogs) ? adv.wasteLogs : [],
    customers: Array.isArray(adv?.customers) ? adv.customers : [],
    reviews: Array.isArray(adv?.reviews) ? adv.reviews : [],
    shifts: Array.isArray(adv?.shifts) ? adv.shifts : [],
    attendance: Array.isArray(adv?.attendance) ? adv.attendance : [],
    tasks: Array.isArray(adv?.tasks) ? adv.tasks : [],
    settlements: Array.isArray(adv?.settlements) ? adv.settlements : [],
    expenses: Array.isArray(adv?.expenses) ? adv.expenses : [],
    branchPriceOverrides: adv?.branchPriceOverrides || {},
    franchiseRoyaltyPct: adv?.franchiseRoyaltyPct || {},
    automationRules: Array.isArray(adv?.automationRules) ? adv.automationRules : [],
    automationEvents: Array.isArray(adv?.automationEvents) ? adv.automationEvents : [],
  };

  try {
    const result = await runOrchestratedAgentTask({
      agentKey: 'restaurant_manager',
      orgId: parsed.data.orgId,
      branchId: parsed.data.branchId,
      actorId: ctx.userId,
      actorRole: ctx.role,
      preferGemini: false,
      fallbackResult: () => buildExecutiveBrief(orders, products, safeAdvanced, parsed.data.branchId),
    });
    res.json({
      brief: result.data,
      providerMode: result.providerMode,
      modelName: result.modelName,
      latencyMs: result.latencyMs,
      note: result.note,
    });
  } catch (err) {
    res.status(403).json({ error: err instanceof Error ? err.message : 'Agent error.' });
  }
});

app.post('/api/ai/agents/order-validate', async (req, res) => {
  const ctx = requireOrchestratorStaff(req, res, 'order_agent');
  if (!ctx || !ctx.session) return;
  const order = req.body?.order as OrderRecord | undefined;
  const existingOrders = Array.isArray(req.body?.existingOrders)
    ? (req.body.existingOrders as OrderRecord[])
    : [];
  const products = Array.isArray(req.body?.products)
    ? (req.body.products as MenuProduct[])
    : [];
  if (!order || !Array.isArray(order.items)) {
    res.status(400).json({ error: 'Valid order payload required.' });
    return;
  }
  if (order.restaurantId && !canAccessRestaurant(ctx.session, order.restaurantId)) {
    res.status(403).json({ error: 'Access denied for this organization.' });
    return;
  }
  const result = await runOrchestratedAgentTask({
    agentKey: 'order_agent',
    orgId: order.restaurantId || 'all',
    branchId: order.branchId || 'all',
    actorId: ctx.userId,
    actorRole: ctx.role,
    preferGemini: false,
    fallbackResult: () => validateOrderForAnomalies(order, existingOrders, products),
  });
  res.json({ report: result.data, providerMode: result.providerMode, note: result.note });
});

app.post('/api/ai/agents/kitchen-intel', async (req, res) => {
  const ctx = requireOrchestratorStaff(req, res, 'kitchen_agent');
  if (!ctx || !ctx.session) return;
  const orgId = typeof req.body?.orgId === 'string' ? req.body.orgId : 'all';
  if (orgId !== 'all' && !canAccessRestaurant(ctx.session, orgId)) {
    res.status(403).json({ error: 'Access denied for this organization.' });
    return;
  }
  const orders = Array.isArray(req.body?.orders) ? (req.body.orders as OrderRecord[]) : [];
  const products = Array.isArray(req.body?.products) ? (req.body.products as MenuProduct[]) : [];
  const result = await runOrchestratedAgentTask({
    agentKey: 'kitchen_agent',
    orgId,
    branchId: typeof req.body?.branchId === 'string' ? req.body.branchId : 'all',
    actorId: ctx.userId,
    actorRole: ctx.role,
    preferGemini: false,
    fallbackResult: () => analyzeKitchenWorkload(orders, products),
  });
  res.json({ workload: result.data, providerMode: result.providerMode, note: result.note });
});

app.post('/api/ai/agents/delivery-risk', async (req, res) => {
  const ctx = requireOrchestratorStaff(req, res, 'delivery_agent');
  if (!ctx || !ctx.session) return;
  const orders = Array.isArray(req.body?.orders) ? (req.body.orders as OrderRecord[]) : [];
  const products = Array.isArray(req.body?.products) ? (req.body.products as MenuProduct[]) : [];
  const orgId = typeof req.body?.orgId === 'string' ? req.body.orgId : 'all';
  if (orgId !== 'all' && !canAccessRestaurant(ctx.session, orgId)) {
    res.status(403).json({ error: 'Access denied for this organization.' });
    return;
  }
  const result = await runOrchestratedAgentTask({
    agentKey: 'delivery_agent',
    orgId,
    branchId: typeof req.body?.branchId === 'string' ? req.body.branchId : 'all',
    actorId: ctx.userId,
    actorRole: ctx.role,
    preferGemini: false,
    fallbackResult: () =>
      orders
        .filter((o) => !['completed', 'cancelled'].includes(o.status))
        .map((o) => ({
          orderId: o.id,
          orderNumber: o.orderNumber,
          risk: assessDeliveryDelayRisk(o, orders, products),
        }))
        .sort((a, b) => b.risk.priorityScore - a.risk.priorityScore),
  });
  res.json({ risks: result.data, providerMode: result.providerMode, note: result.note });
});

app.post('/api/ai/agents/inventory-forecast', async (req, res) => {
  const ctx = requireOrchestratorStaff(req, res, 'inventory_agent');
  if (!ctx || !ctx.session) return;
  const orgId = typeof req.body?.orgId === 'string' ? req.body.orgId : 'all';
  const branchId = typeof req.body?.branchId === 'string' ? req.body.branchId : 'all';
  if (orgId !== 'all' && !canAccessRestaurant(ctx.session, orgId)) {
    res.status(403).json({ error: 'Access denied for this organization.' });
    return;
  }
  const adv = (req.body?.advanced || {}) as AdvancedState;
  const orders = Array.isArray(req.body?.orders) ? (req.body.orders as OrderRecord[]) : [];
  const result = await runOrchestratedAgentTask({
    agentKey: 'inventory_agent',
    orgId,
    branchId,
    actorId: ctx.userId,
    actorRole: ctx.role,
    preferGemini: false,
    fallbackResult: () => analyzeInventoryForecast(adv, orders, branchId),
  });
  res.json({ forecast: result.data, providerMode: result.providerMode, note: result.note });
});

// ---------- Group Ordering Shared Table Cart Sync (Real-Time Multi-Phone SSE) ----------
const groupCartItemSchema = z.object({
  id: z.string().min(1).max(128),
  participantName: z.string().min(1).max(60),
  productId: z.string().min(1).max(128),
  name: z.string().min(1).max(120),
  unitPrice: z.number().min(0).max(100_000),
  quantity: z.number().int().min(1).max(40),
  isVeg: z.boolean(),
  note: z.string().max(200).optional(),
  addedAtMs: z.number(),
});

type GroupCartItemPayload = z.infer<typeof groupCartItemSchema>;
type GroupMember = { name: string; lastSeenMs: number };

const groupCarts = new Map<string, GroupCartItemPayload[]>();
const groupMembers = new Map<string, GroupMember[]>();
const groupSseClients = new Map<string, Set<Response>>();

function groupKey(restaurantId: string, tableId: string): string {
  return `${restaurantId}:${tableId}`;
}

function getActiveGroupMembers(key: string): string[] {
  const cutoff = Date.now() - 45 * 60_000;
  const active = (groupMembers.get(key) ?? []).filter((m) => m.lastSeenMs >= cutoff);
  groupMembers.set(key, active);
  const itemNames = (groupCarts.get(key) ?? []).map((i) => i.participantName);
  return Array.from(new Set([...active.map((m) => m.name), ...itemNames]));
}

function touchGroupMember(key: string, name: string): void {
  const clean = name.trim().slice(0, 60);
  if (!clean) return;
  const now = Date.now();
  const current = (groupMembers.get(key) ?? []).filter((m) => m.name !== clean);
  current.push({ name: clean, lastSeenMs: now });
  groupMembers.set(key, current.slice(-24));
}

function broadcastGroupCart(key: string, eventText?: string): void {
  const clients = groupSseClients.get(key);
  if (!clients || clients.size === 0) return;
  const payload = {
    items: groupCarts.get(key) ?? [],
    members: getActiveGroupMembers(key),
    eventText: eventText || '',
    updatedAtMs: Date.now(),
  };
  const frame = `event: group:updated\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const clientRes of clients) {
    try {
      clientRes.write(frame);
    } catch {
      clients.delete(clientRes);
    }
  }
}

app.get('/api/group-cart', (req, res) => {
  const rest = String(req.query.restaurantId || '').trim();
  const tableId = String(req.query.tableId || '').trim();
  if (!rest || !tableId) {
    res.status(400).json({ error: 'restaurantId and tableId are required.' });
    return;
  }
  const key = groupKey(rest, tableId);
  res.json({
    items: groupCarts.get(key) ?? [],
    members: getActiveGroupMembers(key),
  });
});

app.get('/api/group-cart/stream', (req, res) => {
  const rest = String(req.query.restaurantId || '').trim();
  const tableId = String(req.query.tableId || '').trim();
  if (!rest || !tableId) {
    res.status(400).json({ error: 'restaurantId and tableId are required.' });
    return;
  }
  const key = groupKey(rest, tableId);

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let clients = groupSseClients.get(key);
  if (!clients) {
    clients = new Set();
    groupSseClients.set(key, clients);
  }
  clients.add(res);

  res.write(
    `event: group:updated\ndata: ${JSON.stringify({
      items: groupCarts.get(key) ?? [],
      members: getActiveGroupMembers(key),
      eventText: '',
      updatedAtMs: Date.now(),
    })}\n\n`,
  );

  const keepAlive = setInterval(() => {
    try {
      res.write(': keepalive\n\n');
    } catch {
      clearInterval(keepAlive);
    }
  }, 25_000);

  req.on('close', () => {
    clearInterval(keepAlive);
    const set = groupSseClients.get(key);
    if (set) {
      set.delete(res);
      if (set.size === 0) groupSseClients.delete(key);
    }
  });
});

app.post('/api/group-cart/join', (req, res) => {
  const parsed = z
    .object({
      restaurantId: z.string().min(1).max(128),
      tableId: z.string().min(1).max(128),
      participantName: z.string().min(1).max(60),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid join payload.' });
    return;
  }
  const key = groupKey(parsed.data.restaurantId, parsed.data.tableId);
  touchGroupMember(key, parsed.data.participantName);
  const members = getActiveGroupMembers(key);
  broadcastGroupCart(key, `${parsed.data.participantName} joined the table cart`);
  res.json({ items: groupCarts.get(key) ?? [], members });
});

app.post('/api/group-cart/add', (req, res) => {
  const parsed = z
    .object({
      restaurantId: z.string().min(1).max(128),
      tableId: z.string().min(1).max(128),
      item: groupCartItemSchema,
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid group cart item.' });
    return;
  }
  const key = groupKey(parsed.data.restaurantId, parsed.data.tableId);
  touchGroupMember(key, parsed.data.item.participantName);
  const current = groupCarts.get(key) ?? [];
  const existingIdx = current.findIndex(
    (c) =>
      c.productId === parsed.data.item.productId &&
      c.participantName.toLowerCase() === parsed.data.item.participantName.toLowerCase() &&
      (c.note || '') === (parsed.data.item.note || ''),
  );
  const next =
    existingIdx >= 0
      ? current.map((c, idx) =>
          idx === existingIdx
            ? { ...c, quantity: Math.min(40, c.quantity + parsed.data.item.quantity) }
            : c,
        )
      : [...current, parsed.data.item].slice(-80);
  groupCarts.set(key, next);
  const members = getActiveGroupMembers(key);
  broadcastGroupCart(
    key,
    `${parsed.data.item.participantName} added ${parsed.data.item.quantity}× ${parsed.data.item.name}`,
  );
  res.status(201).json({ items: next, members });
});

app.patch('/api/group-cart/item', (req, res) => {
  const parsed = z
    .object({
      restaurantId: z.string().min(1).max(128),
      tableId: z.string().min(1).max(128),
      itemId: z.string().min(1).max(128),
      quantity: z.number().int().min(0).max(40),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid group cart update payload.' });
    return;
  }
  const key = groupKey(parsed.data.restaurantId, parsed.data.tableId);
  const current = groupCarts.get(key) ?? [];
  const next =
    parsed.data.quantity <= 0
      ? current.filter((i) => i.id !== parsed.data.itemId)
      : current.map((i) => (i.id === parsed.data.itemId ? { ...i, quantity: parsed.data.quantity } : i));
  groupCarts.set(key, next);
  const members = getActiveGroupMembers(key);
  broadcastGroupCart(key);
  res.json({ items: next, members });
});

app.delete('/api/group-cart/item', (req, res) => {
  const parsed = z
    .object({
      restaurantId: z.string().min(1).max(128),
      tableId: z.string().min(1).max(128),
      itemId: z.string().min(1).max(128),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid group cart delete request.' });
    return;
  }
  const key = groupKey(parsed.data.restaurantId, parsed.data.tableId);
  const next = (groupCarts.get(key) ?? []).filter((i) => i.id !== parsed.data.itemId);
  groupCarts.set(key, next);
  const members = getActiveGroupMembers(key);
  broadcastGroupCart(key);
  res.json({ items: next, members });
});

app.post('/api/group-cart/clear', (req, res) => {
  const parsed = z
    .object({
      restaurantId: z.string().min(1).max(128),
      tableId: z.string().min(1).max(128),
      reason: z.string().max(120).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid group cart clear request.' });
    return;
  }
  const key = groupKey(parsed.data.restaurantId, parsed.data.tableId);
  groupCarts.delete(key);
  broadcastGroupCart(key, parsed.data.reason || 'Shared table cart cleared');
  res.json({ items: [], members: getActiveGroupMembers(key) });
});

const splitSettleSchema = z.object({
  restaurantId: z.string().min(1).max(128),
  orderId: z.string().min(1).max(128),
  orderNumber: z.string().min(1).max(32),
  sessionId: z.string().max(128).optional(),
  splitMode: z.enum(['full', 'partial', 'equal_split', 'by_round', 'by_items', 'custom']).optional(),
  allocatedRoundIds: z.array(z.string().max(128)).max(50).optional(),
  allocatedItems: z
    .array(
      z.object({
        roundId: z.string().max(128).optional(),
        itemName: z.string().max(120),
        qty: z.number().int().min(1).max(99),
        amount: z.number().min(0).max(1_300_000),
      }),
    )
    .max(100)
    .optional(),
  idempotencyKey: z.string().max(128).optional(),
  billTotal: z.number().positive().max(1_300_000),
  tipAmount: z.number().min(0).max(200_000).default(0),
  loyaltyDiscount: z.number().min(0).max(200_000).default(0),
  loyaltyPointsUsed: z.number().int().min(0).max(500_000).default(0),
  legs: z
    .array(
      z.object({
        payerName: z.string().min(1).max(60),
        method: z.enum([
          'upi',
          'card',
          'cash',
          'wallet',
          'loyalty',
          'online',
          'cod',
          'cop',
          'apple_pay',
          'mada',
          'stc_pay',
          'tap',
          'hyperpay',
          'paytabs',
          'tabby',
          'tamara',
        ]),
        amount: z.number().positive().max(1_300_000),
      }),
    )
    .min(1)
    .max(20),
});

app.post('/api/payments/split-settle', (req, res) => {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required to record payment settlements.' });
    return;
  }
  const uid = verifyRbacToken(authHeader.slice(7).trim());
  const session = uid ? resolveEffectiveSession(uid) : null;
  if (!session || !session.user.active) {
    res.status(401).json({ error: 'Invalid or deactivated user session.' });
    return;
  }
  const parsed = splitSettleSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid split settlement payload.' });
    return;
  }
  if (!canAccessRestaurant(session, parsed.data.restaurantId)) {
    res.status(403).json({ error: 'Access denied for this restaurant.' });
    return;
  }
  if (!checkPermission(session, 'payments', 'create')) {
    logAccessAudit({
      actorUserId: session.user.id,
      actorEmail: session.user.email,
      actorRole: session.roles[0]?.name || 'User',
      restaurantId: parsed.data.restaurantId,
      action: 'access_denied',
      targetType: 'access_denied',
      targetId: parsed.data.orderId,
      summary: 'Blocked POST /api/payments/split-settle (requires payments:create).',
    });
    res.status(403).json({ error: 'Access denied: missing permission payments:create.' });
    return;
  }
  const {
    restaurantId,
    orderId,
    sessionId: explicitSessionId,
    splitMode,
    allocatedRoundIds,
    allocatedItems,
    idempotencyKey,
    billTotal,
    tipAmount,
    loyaltyDiscount,
    legs,
  } = parsed.data;

  const actorName = session.user.name || session.user.email || 'Cashier';
  const liveList = liveOrdersByRestaurant.get(restaurantId) ?? [];
  const linkedOrder = liveList.find((o) => o.id === orderId) || getLocalDoc<LiveOrderPayload>('orders', orderId);
  const resolvedSessionId = explicitSessionId || linkedOrder?.tableSessionId;

  if (resolvedSessionId) {
    try {
      const result = recordSessionPayment({
        restaurantId,
        sessionId: resolvedSessionId,
        legs,
        splitMode: splitMode || (legs.length > 1 ? 'equal_split' : 'custom'),
        tipAmount,
        discountAmount: loyaltyDiscount,
        allocatedRoundIds,
        allocatedItems,
        recordedBy: actorName,
        idempotencyKey,
      });

      // Keep in-memory liveOrdersByRestaurant synced with any updated order statuses/payments
      if (result.updatedOrders.length > 0) {
        const curList = liveOrdersByRestaurant.get(restaurantId) ?? [];
        const updMap = new Map(result.updatedOrders.map((u) => [u.id, u as unknown as LiveOrderPayload]));
        const nextList = curList.map((o) => updMap.get(o.id) || o);
        liveOrdersByRestaurant.set(restaurantId, nextList);
        result.updatedOrders.forEach((u) => broadcastOrderEvent(restaurantId, 'order:updated', u as unknown as LiveOrderPayload));
      }

      broadcastRealtimeWsEvent(restaurantId, 'session:updated', result.session);
      if (result.autoClosed && result.releasedTableId) {
        const tbl = getLocalDoc<RestaurantTable>('tables', result.releasedTableId);
        if (tbl) broadcastRealtimeWsEvent(restaurantId, 'table:updated', tbl);
        const aud: AuditLogRecord = {
          id: `aud-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
          restaurantId,
          actorUid: session.user.id,
          actorRole: session.roles[0]?.name || 'cashier',
          action: 'session.auto_closed',
          entityType: 'table_session',
          entityId: result.session.id,
          summary: `Session ${result.session.sessionCode} (Table ${result.session.tableNumber}) auto-closed after full settlement (${result.receiptRef}). Table marked available.`,
          createdAtMs: Date.now(),
        };
        upsertLocalDoc('auditLogs', aud.id, aud);
        pushAndBroadcastNotification({
          restaurantId,
          eventType: 'SESSION_CLOSED',
          targetRole: 'all',
          tableNumber: result.session.tableNumber,
          title: `Table ${result.session.tableNumber} Settled & Closed`,
          message: `Session ${result.session.sessionCode} paid in full (${result.receiptRef}) and table released automatically.`,
          dedupeKey: `SESSION_CLOSED:${result.session.id}:${result.receiptRef}`,
        });
      }

      const collected = Math.round(legs.reduce((s, l) => s + l.amount, 0) * 100) / 100;
      res.status(201).json({
        receiptRef: result.receiptRef,
        dueAmount: result.session.totalAmount,
        collected,
        remainingBalance: result.session.remainingBalance,
        overpaidAmount: 0,
        settlementStatus: result.session.remainingBalance <= 0.01 ? 'settled' : 'partial',
        reconciled: result.session.remainingBalance <= 0.01,
        settledAt: new Date().toISOString(),
        session: result.session,
        transactions: result.transactions,
        autoClosed: result.autoClosed,
      });
      return;
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to settle session.' });
      return;
    }
  }

  const dueAmount = Math.max(0, Math.round((billTotal - loyaltyDiscount + tipAmount) * 100) / 100);
  const collected = Math.round(legs.reduce((s, l) => s + l.amount, 0) * 100) / 100;
  const remainingBalance = Math.max(0, Math.round((dueAmount - collected) * 100) / 100);
  const overpaidAmount = Math.max(0, Math.round((collected - dueAmount) * 100) / 100);
  const settlementStatus = remainingBalance === 0 ? 'settled' : collected > 0 ? 'partial' : 'unpaid';
  const reconciled = remainingBalance === 0 && overpaidAmount === 0;
  const receiptRef = `STL-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

  recordStandalonePaymentTransaction({
    restaurantId,
    branchId: linkedOrder?.branchId,
    orderId,
    receiptRef,
    legs,
    tipAmount,
    discountAmount: loyaltyDiscount,
    splitMode: splitMode || (legs.length > 1 ? 'equal_split' : 'full'),
    recordedBy: actorName,
  });

  res.status(201).json({
    receiptRef,
    dueAmount,
    collected,
    remainingBalance,
    overpaidAmount,
    settlementStatus,
    reconciled,
    settledAt: new Date().toISOString(),
  });
});

// ---------- Open Table Sessions, Multi-Round Running Bills & Split Payment API ----------
ensureTableSessionSchema();

app.get('/api/table-sessions', (req, res) => {
  const restaurantId = typeof req.query.restaurantId === 'string' ? req.query.restaurantId.trim() : '';
  if (!restaurantId || !/^[a-zA-Z0-9_-]+$/.test(restaurantId)) {
    res.status(400).json({ error: 'Valid restaurantId query parameter is required.' });
    return;
  }
  const branchId = typeof req.query.branchId === 'string' ? req.query.branchId.trim() : undefined;
  const status = typeof req.query.status === 'string' ? req.query.status.trim() : undefined;
  const tableId = typeof req.query.tableId === 'string' ? req.query.tableId.trim() : undefined;

  const session = getAuthenticatedRbac(req);
  if (session && !canAccessRestaurant(session, restaurantId)) {
    res.status(403).json({ error: 'Access denied for this restaurant.' });
    return;
  }

  const sessions = listTableSessions({ restaurantId, branchId, status, tableId });
  res.json({ sessions });
});

app.get('/api/table-sessions/active-for-table', (req, res) => {
  const restaurantId = typeof req.query.restaurantId === 'string' ? req.query.restaurantId.trim() : '';
  const tableId = typeof req.query.tableId === 'string' ? req.query.tableId.trim() : '';
  if (!restaurantId || !tableId) {
    res.status(400).json({ error: 'restaurantId and tableId are required.' });
    return;
  }
  const session = getActiveSessionForTable(restaurantId, tableId);
  res.json({ session });
});

app.get('/api/table-sessions/:id', (req, res) => {
  const sessionId = req.params.id.trim();
  const restaurantId = typeof req.query.restaurantId === 'string' ? req.query.restaurantId.trim() : undefined;
  const found = getTableSessionById(sessionId, restaurantId);
  if (!found) {
    res.status(404).json({ error: 'Table session not found.' });
    return;
  }
  res.json({ session: found });
});

const openSessionSchema = z.object({
  restaurantId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  branchId: z.string().max(128).optional(),
  tableId: z.string().min(1).max(128),
  tableNumber: z.string().min(1).max(24),
  guestName: z.string().max(80).optional(),
  guestPhone: z.string().max(32).optional(),
  guestCount: z.number().int().min(1).max(30).optional(),
  notes: z.string().max(240).optional(),
});

app.post('/api/table-sessions/open', (req, res) => {
  const parsed = openSessionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid table session open payload.' });
    return;
  }
  const authSession = getAuthenticatedRbac(req);
  if (authSession && !canAccessRestaurant(authSession, parsed.data.restaurantId)) {
    res.status(403).json({ error: 'Access denied for this restaurant.' });
    return;
  }
  const restDoc = getLocalDoc<Restaurant>('restaurants', parsed.data.restaurantId);
  const { session: tblSession, created } = openOrGetTableSession({
    ...parsed.data,
    openedBy: authSession?.user.name || authSession?.user.email || parsed.data.guestName || 'guest',
    currency: restDoc?.currency || 'AED',
  });
  if (created) {
    broadcastRealtimeWsEvent(parsed.data.restaurantId, 'session:updated', tblSession);
    const tblDoc = getLocalDoc<RestaurantTable>('tables', tblSession.tableId);
    if (tblDoc) broadcastRealtimeWsEvent(parsed.data.restaurantId, 'table:updated', tblDoc);
    pushAndBroadcastNotification({
      restaurantId: parsed.data.restaurantId,
      eventType: 'SESSION_OPENED',
      targetRole: 'waiter',
      tableNumber: tblSession.tableNumber,
      title: `Session Opened · Table ${tblSession.tableNumber}`,
      message: `${tblSession.sessionCode} started for ${tblSession.guestName} (${tblSession.guestCount} guests).`,
      dedupeKey: `SESSION_OPENED:${tblSession.id}`,
    });
  }
  res.status(created ? 201 : 200).json({ session: tblSession, created });
});

app.post('/api/table-sessions/:id/request-bill', rateLimit(30, 60_000), (req, res) => {
  const sessionId = req.params.id.trim();
  const restaurantId = typeof req.body?.restaurantId === 'string' ? req.body.restaurantId.trim() : '';
  if (!sessionId || !restaurantId) {
    res.status(400).json({ error: 'sessionId and restaurantId are required.' });
    return;
  }
  const updated = markSessionBillingRequested(sessionId, restaurantId);
  if (!updated) {
    res.status(404).json({ error: 'Table session not found.' });
    return;
  }
  broadcastRealtimeWsEvent(restaurantId, 'session:updated', updated);
  pushAndBroadcastNotification({
    restaurantId,
    eventType: 'BILL_REQUESTED',
    targetRole: 'all',
    tableNumber: updated.tableNumber,
    title: `Bill Requested · Table ${updated.tableNumber}`,
    message: `${updated.sessionCode} requested the running bill (${updated.roundCount} rounds · balance ${updated.remainingBalance.toFixed(2)} ${updated.currency}).`,
    dedupeKey: `BILL_REQUESTED:${updated.id}:${Math.floor(Date.now() / 15000)}`,
  });
  res.json({ session: updated });
});

const sessionPaySchema = z.object({
  restaurantId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  splitMode: z.enum(['full', 'partial', 'equal_split', 'by_round', 'by_items', 'custom']).default('custom'),
  tipAmount: z.number().min(0).max(200_000).default(0),
  discountAmount: z.number().min(0).max(200_000).default(0),
  allocatedRoundIds: z.array(z.string().max(128)).max(50).optional(),
  allocatedItems: z
    .array(
      z.object({
        roundId: z.string().max(128).optional(),
        itemName: z.string().max(120),
        qty: z.number().int().min(1).max(99),
        amount: z.number().min(0).max(1_300_000),
      }),
    )
    .max(100)
    .optional(),
  idempotencyKey: z.string().max(128).optional(),
  guestCheckout: z.boolean().optional(),
  legs: z
    .array(
      z.object({
        payerName: z.string().min(1).max(60),
        method: z.enum([
          'upi',
          'card',
          'cash',
          'wallet',
          'loyalty',
          'online',
          'cod',
          'cop',
          'apple_pay',
          'mada',
          'stc_pay',
          'tap',
          'hyperpay',
          'paytabs',
          'tabby',
          'tamara',
        ]),
        amount: z.number().positive().max(1_300_000),
      }),
    )
    .min(1)
    .max(20),
});

app.post('/api/table-sessions/:id/pay', (req, res) => {
  const sessionId = req.params.id.trim();
  const parsed = sessionPaySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid table session payment payload.' });
    return;
  }
  const authSession = getAuthenticatedRbac(req);
  if (!parsed.data.guestCheckout) {
    if (!authSession || !authSession.user.active) {
      res.status(401).json({ error: 'Authentication required to record staff payments.' });
      return;
    }
    if (!canAccessRestaurant(authSession, parsed.data.restaurantId)) {
      res.status(403).json({ error: 'Access denied for this restaurant.' });
      return;
    }
    if (!checkPermission(authSession, 'payments', 'create')) {
      res.status(403).json({ error: 'Access denied: missing permission payments:create.' });
      return;
    }
  } else {
    // Guest QR self-pay: cash legs are blocked for unverified self-pay (cash must be collected by cashier/waiter)
    const hasCashLeg = parsed.data.legs.some((l) => l.method === 'cash' || l.method === 'cod' || l.method === 'cop');
    if (hasCashLeg && !authSession) {
      res.status(400).json({ error: 'Cash payments must be recorded by your waiter or cashier. Choose card, Apple Pay, mada, STC Pay, or online.' });
      return;
    }
  }

  const actorName = authSession
    ? authSession.user.name || authSession.user.email || 'Cashier'
    : parsed.data.legs[0]?.payerName || 'QR Guest Self-Pay';

  try {
    const result = recordSessionPayment({
      restaurantId: parsed.data.restaurantId,
      sessionId,
      legs: parsed.data.legs,
      splitMode: parsed.data.splitMode,
      tipAmount: parsed.data.tipAmount,
      discountAmount: parsed.data.discountAmount,
      allocatedRoundIds: parsed.data.allocatedRoundIds,
      allocatedItems: parsed.data.allocatedItems,
      recordedBy: actorName,
      idempotencyKey: parsed.data.idempotencyKey,
    });

    if (result.updatedOrders.length > 0) {
      const curList = liveOrdersByRestaurant.get(parsed.data.restaurantId) ?? [];
      const updMap = new Map(result.updatedOrders.map((u) => [u.id, u as unknown as LiveOrderPayload]));
      const nextList = curList.map((o) => updMap.get(o.id) || o);
      liveOrdersByRestaurant.set(parsed.data.restaurantId, nextList);
      result.updatedOrders.forEach((u) => broadcastOrderEvent(parsed.data.restaurantId, 'order:updated', u as unknown as LiveOrderPayload));
    }

    broadcastRealtimeWsEvent(parsed.data.restaurantId, 'session:updated', result.session);
    const collectedAmt = Math.round(parsed.data.legs.reduce((s, l) => s + l.amount, 0) * 100) / 100;

    if (!result.duplicate) {
      const aud: AuditLogRecord = {
        id: `aud-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
        restaurantId: parsed.data.restaurantId,
        actorUid: authSession?.user.id || 'guest-qr',
        actorRole: authSession?.roles[0]?.name || 'guest',
        action: result.autoClosed ? 'session.settled_and_auto_closed' : 'session.partial_payment',
        entityType: 'table_session',
        entityId: result.session.id,
        summary: `${result.autoClosed ? 'Full payment & auto-closure' : 'Partial payment'} of ${collectedAmt.toFixed(2)} ${result.session.currency} on Table ${result.session.tableNumber} (${result.session.sessionCode}) · Receipt ${result.receiptRef}.`,
        createdAtMs: Date.now(),
      };
      upsertLocalDoc('auditLogs', aud.id, aud);

      pushAndBroadcastNotification({
        restaurantId: parsed.data.restaurantId,
        eventType: result.autoClosed ? 'SESSION_CLOSED' : 'PARTIAL_PAYMENT_COMPLETED',
        targetRole: 'all',
        tableNumber: result.session.tableNumber,
        title: result.autoClosed
          ? `Table ${result.session.tableNumber} Settled & Auto-Closed`
          : `Partial Payment · Table ${result.session.tableNumber}`,
        message: result.autoClosed
          ? `Session ${result.session.sessionCode} settled in full (${result.receiptRef}) and table marked available.`
          : `Collected ${collectedAmt.toFixed(2)} ${result.session.currency} (${result.receiptRef}). Remaining balance: ${result.session.remainingBalance.toFixed(2)} ${result.session.currency}.`,
        dedupeKey: `PAY:${result.session.id}:${result.receiptRef}`,
      });
    }

    if (result.releasedTableId) {
      const tblDoc = getLocalDoc<RestaurantTable>('tables', result.releasedTableId);
      if (tblDoc) broadcastRealtimeWsEvent(parsed.data.restaurantId, 'table:updated', tblDoc);
    }

    res.status(result.duplicate ? 200 : 201).json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to process payment.' });
  }
});

app.post('/api/table-sessions/:id/close', (req, res) => {
  const sessionId = req.params.id.trim();
  const authSession = getAuthenticatedRbac(req);
  if (!authSession || !authSession.user.active) {
    res.status(401).json({ error: 'Authentication required to close table sessions.' });
    return;
  }
  const parsed = z
    .object({
      restaurantId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
      force: z.boolean().optional(),
      reason: z.string().max(240).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid session close payload.' });
    return;
  }
  if (!canAccessRestaurant(authSession, parsed.data.restaurantId)) {
    res.status(403).json({ error: 'Access denied for this restaurant.' });
    return;
  }
  try {
    const { session: closed, releasedTableId } = closeTableSessionManual({
      restaurantId: parsed.data.restaurantId,
      sessionId,
      closedBy: authSession.user.name || authSession.user.email || 'Manager',
      force: parsed.data.force,
      reason: parsed.data.reason,
    });
    const aud: AuditLogRecord = {
      id: `aud-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
      restaurantId: parsed.data.restaurantId,
      actorUid: authSession.user.id,
      actorRole: authSession.roles[0]?.name || 'manager',
      action: 'session.closed_manual',
      entityType: 'table_session',
      entityId: closed.id,
      summary: `Session ${closed.sessionCode} (Table ${closed.tableNumber}) closed manually by ${closed.closedBy || 'staff'}.`,
      createdAtMs: Date.now(),
    };
    upsertLocalDoc('auditLogs', aud.id, aud);
    broadcastRealtimeWsEvent(parsed.data.restaurantId, 'session:updated', closed);
    const tblDoc = getLocalDoc<RestaurantTable>('tables', releasedTableId);
    if (tblDoc) broadcastRealtimeWsEvent(parsed.data.restaurantId, 'table:updated', tblDoc);
    pushAndBroadcastNotification({
      restaurantId: parsed.data.restaurantId,
      eventType: 'SESSION_CLOSED',
      targetRole: 'all',
      tableNumber: closed.tableNumber,
      title: `Session Closed · Table ${closed.tableNumber}`,
      message: `${closed.sessionCode} closed and Table ${closed.tableNumber} marked available.`,
      dedupeKey: `SESSION_CLOSED_MANUAL:${closed.id}`,
    });
    res.json({ session: closed });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to close session.' });
  }
});

app.post('/api/table-sessions/:id/transfer', (req, res) => {
  const sessionId = req.params.id.trim();
  const authSession = getAuthenticatedRbac(req);
  if (!authSession || !authSession.user.active) {
    res.status(401).json({ error: 'Authentication required to transfer table sessions.' });
    return;
  }
  const parsed = z
    .object({
      restaurantId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
      toTableId: z.string().min(1).max(128),
      toTableNumber: z.string().min(1).max(24),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid session transfer payload.' });
    return;
  }
  if (!canAccessRestaurant(authSession, parsed.data.restaurantId)) {
    res.status(403).json({ error: 'Access denied for this restaurant.' });
    return;
  }
  const prevSession = getTableSessionById(sessionId, parsed.data.restaurantId);
  if (!prevSession) {
    res.status(404).json({ error: 'Table session not found.' });
    return;
  }
  const oldTableId = prevSession.tableId;
  const moved = transferTableSession({
    restaurantId: parsed.data.restaurantId,
    sessionId,
    toTableId: parsed.data.toTableId,
    toTableNumber: parsed.data.toTableNumber,
  });
  if (!moved) {
    res.status(404).json({ error: 'Unable to transfer table session.' });
    return;
  }
  broadcastRealtimeWsEvent(parsed.data.restaurantId, 'session:updated', moved);
  const oldTbl = getLocalDoc<RestaurantTable>('tables', oldTableId);
  if (oldTbl) broadcastRealtimeWsEvent(parsed.data.restaurantId, 'table:updated', oldTbl);
  const newTbl = getLocalDoc<RestaurantTable>('tables', moved.tableId);
  if (newTbl) broadcastRealtimeWsEvent(parsed.data.restaurantId, 'table:updated', newTbl);
  res.json({ session: moved });
});

app.get('/api/analytics/billing', (req, res) => {
  const restaurantId = typeof req.query.restaurantId === 'string' ? req.query.restaurantId.trim() : '';
  if (!restaurantId || !/^[a-zA-Z0-9_-]+$/.test(restaurantId)) {
    res.status(400).json({ error: 'Valid restaurantId query parameter is required.' });
    return;
  }
  const branchId = typeof req.query.branchId === 'string' ? req.query.branchId.trim() : 'all';
  const authSession = getAuthenticatedRbac(req);
  if (authSession && !canAccessRestaurant(authSession, restaurantId)) {
    res.status(403).json({ error: 'Access denied for this restaurant.' });
    return;
  }
  const branches = listLocalDocs<Branch>('branches').filter((b) => b.restaurantId === restaurantId);
  const report = buildBillingAnalyticsReport({ restaurantId, branchId, branches });
  res.json({ report });
});

// ---------- Dynamic RBAC & Permission Management Center API ----------
function broadcastRbacUpdated(reason: string) {
  const frame = `event: rbac:updated\ndata: ${JSON.stringify({ reason, at: Date.now() })}\n\n`;
  for (const [, clients] of sseClientsByRestaurant.entries()) {
    for (const client of clients) {
      try {
        client.res.write(frame);
      } catch {
        clients.delete(client);
      }
    }
  }
}

function getAuthenticatedRbac(req: Request): ReturnType<typeof resolveEffectiveSession> {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return null;
  const uid = verifyRbacToken(header.slice(7).trim());
  if (!uid) return null;
  return resolveEffectiveSession(uid);
}

function requireRbac(module: RbacModuleKey, action: RbacAction) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const session = getAuthenticatedRbac(req);
    if (!session) {
      res.status(401).json({ error: 'Authentication required for this RBAC operation.' });
      return;
    }
    if (!session.user.active) {
      res.status(403).json({ error: 'Account is deactivated.' });
      return;
    }
    if (!checkPermission(session, module, action)) {
      logAccessAudit({
        actorUserId: session.user.id,
        actorEmail: session.user.email,
        actorRole: session.roles[0]?.name || 'User',
        restaurantId: session.user.restaurantId,
        action: 'access_denied',
        targetType: 'access_denied',
        targetId: `${module}:${action}`,
        summary: `Blocked ${req.method} ${req.path} (requires ${module}:${action}).`,
      });
      res.status(403).json({ error: `Access denied: requires ${module}:${action}.` });
      return;
    }
    (req as Request & { rbac?: typeof session }).rbac = session;
    next();
  };
}

app.get('/api/rbac/auth/status', (_req, res) => {
  res.json(getAuthStatus());
});

app.post('/api/rbac/auth/bootstrap', rateLimit(10, 60_000), (req, res) => {
  const parsed = z
    .object({
      username: z.string().min(3).max(32).optional(),
      password: z.string().min(8).max(128),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Valid username (3–32 chars) and password (min 8 chars) required.' });
    return;
  }
  const result = bootstrapSuperAdmin(parsed.data);
  if (result.error) {
    res.status(result.status || 400).json({ error: result.error });
    return;
  }
  broadcastRbacUpdated('auth:bootstrapped');
  res.status(201).json({ token: result.token, session: result.session });
});

app.post('/api/rbac/auth/login', rateLimit(20, 60_000), (req, res) => {
  const parsed = z
    .object({
      username: z.string().min(1).max(64),
      password: z.string().min(1).max(128),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Username and password are required.' });
    return;
  }
  const ip = req.ip || req.socket.remoteAddress || 'local';
  const result = authenticateWithPassword(parsed.data.username, parsed.data.password, ip);
  if (result.error) {
    res.status(result.status || 401).json({ error: result.error });
    return;
  }
  res.json({ token: result.token, session: result.session });
});

app.post('/api/rbac/auth/change-password', (req, res) => {
  const session = getAuthenticatedRbac(req);
  if (!session || !session.user.active) {
    res.status(401).json({ error: 'Sign in required.' });
    return;
  }
  const parsed = z
    .object({
      currentPassword: z.string().min(1).max(128),
      newPassword: z.string().min(8).max(128),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Current password and new password (min 8 chars) required.' });
    return;
  }
  const result = changeOwnPassword(session, parsed.data.currentPassword, parsed.data.newPassword);
  if (result.error) {
    res.status(result.status || 400).json({ error: result.error });
    return;
  }
  broadcastRbacUpdated('auth:password_changed');
  res.json({ token: result.token, session: result.session });
});

app.get('/api/rbac/directory', (req, res) => {
  const session = getAuthenticatedRbac(req);
  if (!session || !session.user.active) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  res.json({ users: getPublicSwitchableUsers() });
});

app.get('/api/rbac/me', (req, res) => {
  const session = getAuthenticatedRbac(req);
  if (!session) {
    res.status(401).json({ error: 'Missing or invalid RBAC token.' });
    return;
  }
  res.json({ session });
});

app.get('/api/rbac/snapshot', (req, res) => {
  const session = getAuthenticatedRbac(req);
  if (!session || !session.user.active) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const allowed =
    checkPermission(session, 'permission_management', 'view') ||
    checkPermission(session, 'user_management', 'view');
  if (!allowed) {
    logAccessAudit({
      actorUserId: session.user.id,
      actorEmail: session.user.email,
      actorRole: session.roles[0]?.name || 'User',
      restaurantId: session.user.restaurantId,
      action: 'access_denied',
      targetType: 'access_denied',
      targetId: 'permission_management:view',
      summary: `Blocked GET /api/rbac/snapshot for ${session.user.email}.`,
    });
    res.status(403).json({ error: 'Access denied: requires permission_management:view or user_management:view.' });
    return;
  }
  res.json({ snapshot: getSnapshot(session) });
});

app.post('/api/rbac/users', requireRbac('user_management', 'create'), (req, res) => {
  const actor = (req as Request & { rbac: NonNullable<ReturnType<typeof resolveEffectiveSession>> }).rbac;
  const parsed = z
    .object({
      username: z.string().min(3).max(32),
      password: z.string().min(8).max(128),
      mustChangePassword: z.boolean().optional(),
      name: z.string().min(1).max(100),
      email: z.string().email().max(160),
      phone: z.string().max(32).optional(),
      restaurantId: z.string().min(1).max(128),
      branchIds: z.array(z.string().min(1).max(128)).max(20).default([]),
      primaryRoleId: z.string().min(1).max(128),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Valid name, unique username (3–32 chars), password (min 8 chars), and email are required.' });
    return;
  }
  const result = createRbacUser(actor, parsed.data);
  if (result.error) {
    res.status(result.status || 400).json({ error: result.error });
    return;
  }
  broadcastRbacUpdated('user:created');
  res.status(201).json({ user: result.user });
});

app.patch('/api/rbac/users/:userId', requireRbac('user_management', 'edit'), (req, res) => {
  const actor = (req as Request & { rbac: NonNullable<ReturnType<typeof resolveEffectiveSession>> }).rbac;
  const parsed = z
    .object({
      username: z.string().min(3).max(32).optional(),
      name: z.string().min(1).max(100).optional(),
      phone: z.string().max(32).optional(),
      active: z.boolean().optional(),
      restaurantId: z.string().min(1).max(128).optional(),
      branchIds: z.array(z.string().min(1).max(128)).max(20).optional(),
      primaryRoleId: z.string().min(1).max(128).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid user update payload.' });
    return;
  }
  const result = updateRbacUser(actor, req.params.userId.trim(), parsed.data);
  if (result.error) {
    res.status(result.status || 400).json({ error: result.error });
    return;
  }
  broadcastRbacUpdated('user:updated');
  res.json({ user: result.user });
});

app.put('/api/rbac/users/:userId/password', requireRbac('user_management', 'edit'), (req, res) => {
  const actor = (req as Request & { rbac: NonNullable<ReturnType<typeof resolveEffectiveSession>> }).rbac;
  const parsed = z
    .object({
      newPassword: z.string().min(8).max(128),
      mustChangePassword: z.boolean().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Password must be at least 8 characters long.' });
    return;
  }
  const result = adminSetUserPassword(actor, req.params.userId.trim(), parsed.data.newPassword, {
    mustChangePassword: parsed.data.mustChangePassword,
  });
  if (result.error) {
    res.status(result.status || 400).json({ error: result.error });
    return;
  }
  broadcastRbacUpdated('auth:password_reset');
  res.json({ user: result.user });
});

app.put('/api/rbac/users/:userId/permissions', requireRbac('permission_management', 'edit'), (req, res) => {
  const actor = (req as Request & { rbac: NonNullable<ReturnType<typeof resolveEffectiveSession>> }).rbac;
  const parsed = z
    .object({
      overrides: z.array(
        z.object({
          permissionKey: z.string().min(3).max(80),
          effect: z.enum(['allow', 'deny', 'inherit']),
        }),
      ).max(300),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid permission overrides payload.' });
    return;
  }
  const result = setUserPermissionOverrides(
    actor,
    req.params.userId.trim(),
    parsed.data.overrides as { permissionKey: PermissionKey; effect: 'allow' | 'deny' | 'inherit' }[],
  );
  if (result.error) {
    res.status(result.status || 400).json({ error: result.error });
    return;
  }
  broadcastRbacUpdated('user_permissions:updated');
  res.json({ user: result.user });
});

app.post('/api/rbac/roles', requireRbac('permission_management', 'create'), (req, res) => {
  const actor = (req as Request & { rbac: NonNullable<ReturnType<typeof resolveEffectiveSession>> }).rbac;
  const parsed = z
    .object({
      name: z.string().min(2).max(60),
      description: z.string().max(240).default(''),
      restaurantId: z.string().min(1).max(128).default('global'),
      permissions: z.array(z.string().min(3).max(80)).max(300).default([]),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid role payload.' });
    return;
  }
  const result = createCustomRole(actor, {
    ...parsed.data,
    permissions: parsed.data.permissions as PermissionKey[],
  });
  if (result.error) {
    res.status(result.status || 400).json({ error: result.error });
    return;
  }
  broadcastRbacUpdated('role:created');
  res.status(201).json({ role: result.role });
});

app.put('/api/rbac/roles/:roleId/permissions', requireRbac('permission_management', 'edit'), (req, res) => {
  const actor = (req as Request & { rbac: NonNullable<ReturnType<typeof resolveEffectiveSession>> }).rbac;
  const parsed = z
    .object({
      permissions: z.array(z.string().min(3).max(80)).max(300),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid role permissions payload.' });
    return;
  }
  const result = updateRolePermissions(
    actor,
    req.params.roleId.trim(),
    parsed.data.permissions as PermissionKey[],
  );
  if (result.error) {
    res.status(result.status || 400).json({ error: result.error });
    return;
  }
  broadcastRbacUpdated('role_permissions:updated');
  res.json({ role: result.role });
});

app.delete('/api/rbac/roles/:roleId', requireRbac('permission_management', 'delete'), (req, res) => {
  const actor = (req as Request & { rbac: NonNullable<ReturnType<typeof resolveEffectiveSession>> }).rbac;
  const result = deleteCustomRole(actor, req.params.roleId.trim());
  if (result.error) {
    res.status(result.status || 400).json({ error: result.error });
    return;
  }
  broadcastRbacUpdated('role:deleted');
  res.json({ ok: true });
});

app.put('/api/rbac/branch-assignments', requireRbac('branch_management', 'edit'), (req, res) => {
  const actor = (req as Request & { rbac: NonNullable<ReturnType<typeof resolveEffectiveSession>> }).rbac;
  const parsed = z
    .object({
      userId: z.string().min(1).max(128),
      restaurantId: z.string().min(1).max(128),
      branchId: z.string().min(1).max(128),
      assignedTables: z.array(z.string().min(1).max(20)).max(60).default([]),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid branch assignment payload.' });
    return;
  }
  const result = upsertBranchAssignment(actor, parsed.data);
  if (result.error) {
    res.status(result.status || 400).json({ error: result.error });
    return;
  }
  broadcastRbacUpdated('branch_assignment:updated');
  res.json({ assignment: result.assignment });
});

app.post('/api/rbac/hydrate', requireRbac('permission_management', 'edit'), (req, res) => {
  const actor = (req as Request & { rbac: NonNullable<ReturnType<typeof resolveEffectiveSession>> }).rbac;
  if (!actor.isSuperAdmin) {
    res.status(403).json({ error: 'Only Admin can hydrate RBAC records from cloud.' });
    return;
  }
  const parsed = z
    .object({
      roles: z
        .array(
          z.object({
            id: z.string().min(1).max(128),
            name: z.string().min(1).max(60),
            slug: z.string().min(1).max(60),
            description: z.string().max(240).default(''),
            isSystem: z.boolean().default(false),
            isSuperAdmin: z.boolean().default(false),
            restaurantId: z.string().min(1).max(128).default('global'),
            createdAt: z.string().max(64).default(''),
          }),
        )
        .max(60)
        .optional(),
      rolePermissions: z
        .array(
          z.object({
            roleId: z.string().min(1).max(128),
            permissions: z.array(z.string().min(3).max(80)).max(200),
          }),
        )
        .max(60)
        .optional(),
      userRoles: z
        .array(
          z.object({
            userId: z.string().min(1).max(128),
            primaryRoleId: z.string().min(1).max(128),
            branchIds: z.array(z.string().min(1).max(128)).max(30).optional(),
          }),
        )
        .max(120)
        .optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid RBAC cloud hydration payload.' });
    return;
  }
  const summary = hydrateRbacFromCloud(actor, {
    roles: parsed.data.roles,
    rolePermissions: parsed.data.rolePermissions?.map((rp) => ({
      roleId: rp.roleId,
      permissions: rp.permissions as PermissionKey[],
    })),
    userRoles: parsed.data.userRoles,
  });
  if (summary.appliedRoles || summary.appliedMatrices || summary.appliedAssignments) {
    broadcastRbacUpdated('rbac:hydrated');
  }
  res.json(summary);
});

// ---------- Database Status & PostgreSQL Admin Init API ----------
app.get('/api/db/status', async (_req, res) => {
  try {
    const pgStatus = await getPostgresStatus();
    res.json(pgStatus);
  } catch (err) {
    console.error('[postgres] Status endpoint error:', err);
    res.status(500).json({ error: 'Unable to check database status.' });
  }
});

app.post('/api/db/postgres/init', (req, res) => {
  const session = requireLocalDbAuth(req, res);
  if (!session) return;
  if (!session.isSuperAdmin) {
    res.status(403).json({ error: 'Only Admin can initialize PostgreSQL tables.' });
    return;
  }
  if (!isPostgresConfigured()) {
    res.status(400).json({ error: 'PostgreSQL DATABASE_URL is not configured.' });
    return;
  }
  ensurePostgresSchema()
    .then(() => {
      res.json({ ok: true });
    })
    .catch((err) => {
      console.error('[postgres] Admin schema init failed:', err);
      res.status(500).json({ error: 'Failed to initialize PostgreSQL schema.' });
    });
});

// ---------- CRM, Loyalty, Coupons & Meta WhatsApp Business Cloud API ----------
function getCrmActor(req: Request) {
  return (req as Request & { rbac: NonNullable<ReturnType<typeof resolveEffectiveSession>> }).rbac;
}

function csvSafeCell(val: unknown): string {
  const s = String(val ?? '');
  const trimmed = s.replace(/\r?\n/g, ' ');
  const neutralized = /^[=+\-@\t\r]/.test(trimmed) ? `'${trimmed}` : trimmed;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

// Public coupon validation endpoint for QR checkout
app.post('/api/crm/coupons/validate', rateLimit(60, 60_000), async (req, res) => {
  const parsed = z.object({
    restaurantId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
    code: z.string().min(1).max(40),
    subtotal: z.number().min(0).max(1_000_000),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ valid: false, discountAmount: 0, message: 'Invalid coupon check payload.' });
    return;
  }
  try {
    const result = await validateCouponForOrder(parsed.data.restaurantId, parsed.data.code, parsed.data.subtotal);
    res.json(result);
  } catch (err) {
    console.error('[crm] Coupon validation error:', err);
    res.status(500).json({ valid: false, discountAmount: 0, message: 'Unable to validate coupon.' });
  }
});

// Public loyalty balance preview endpoint for QR checkout (returns points/rules only — no PII)
app.post('/api/crm/loyalty/preview', rateLimit(40, 60_000), async (req, res) => {
  const parsed = z.object({
    restaurantId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
    phone: z.string().min(6).max(32),
    countryCode: z.string().max(8).default('+91'),
    subtotal: z.number().min(0).max(1_000_000),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid loyalty lookup payload.' });
    return;
  }
  try {
    const result = await previewLoyaltyRedemption(
      parsed.data.restaurantId,
      parsed.data.phone,
      parsed.data.countryCode,
      parsed.data.subtotal,
    );
    res.json(result);
  } catch (err) {
    console.error('[crm] Loyalty preview error:', err);
    res.status(500).json({ error: 'Unable to check loyalty points right now.' });
  }
});

// Public self-service consent preferences endpoints (token-authenticated, masked phone only)
app.get('/api/crm/preferences', rateLimit(60, 60_000), async (req, res) => {
  const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';
  if (!token) {
    res.status(400).json({ error: 'Preference token is required.' });
    return;
  }
  try {
    const pref = await getCustomerPreferenceByToken(token);
    if (!pref) {
      res.status(404).json({ error: 'Preference link is invalid or expired.' });
      return;
    }
    res.json(pref);
  } catch (err) {
    console.error('[crm] Preference fetch error:', err);
    res.status(500).json({ error: 'Unable to load preferences.' });
  }
});

app.post('/api/crm/preferences', rateLimit(30, 60_000), async (req, res) => {
  const parsed = z.object({
    token: z.string().min(16).max(128),
    marketingConsent: z.boolean().optional(),
    transactionalConsent: z.boolean().optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid preference update payload.' });
    return;
  }
  try {
    const pref = await updateCustomerPreferenceByToken(parsed.data.token, {
      marketingConsent: parsed.data.marketingConsent,
      transactionalConsent: parsed.data.transactionalConsent,
    });
    if (!pref) {
      res.status(404).json({ error: 'Preference link is invalid or expired.' });
      return;
    }
    res.json(pref);
  } catch (err) {
    console.error('[crm] Preference update error:', err);
    res.status(500).json({ error: 'Unable to update preferences.' });
  }
});

// Public Meta WhatsApp Business Platform Webhook (GET verification + POST signed callbacks)
app.get('/api/webhooks/whatsapp', async (req, res) => {
  const mode = typeof req.query['hub.mode'] === 'string' ? req.query['hub.mode'] : '';
  const token = typeof req.query['hub.verify_token'] === 'string' ? req.query['hub.verify_token'] : '';
  const challenge = typeof req.query['hub.challenge'] === 'string' ? req.query['hub.challenge'] : '';
  if (mode !== 'subscribe' || !challenge) {
    res.status(400).send('Invalid webhook verification request.');
    return;
  }
  const ok = await verifyWebhookChallenge(token);
  if (!ok) {
    res.status(403).send('Forbidden');
    return;
  }
  res.status(200).send(challenge);
});

app.post('/api/webhooks/whatsapp', async (req, res) => {
  const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
  const signature = typeof req.headers['x-hub-signature-256'] === 'string' ? req.headers['x-hub-signature-256'] : undefined;
  const check = await verifyWebhookSignature(rawBody, signature);
  if (!check.valid) {
    res.status(401).json({ error: 'Invalid webhook signature.' });
    return;
  }
  try {
    await processWhatsappWebhookPayload(req.body, check.matchedRestaurantId);
    res.status(200).json({ received: true });
  } catch (err) {
    console.error('[whatsapp] Webhook processing error:', err);
    res.status(500).json({ error: 'Webhook processing error.' });
  }
});

app.get('/api/crm/summary', requireRbac('customer_management', 'view'), async (req, res) => {
  const restaurantId = typeof req.query.restaurantId === 'string' ? req.query.restaurantId.trim() : '';
  const actor = getCrmActor(req);
  if (!restaurantId || !canAccessRestaurant(actor, restaurantId)) {
    res.status(403).json({ error: 'Access denied for this restaurant.' });
    return;
  }
  try {
    const summary = await getCrmDashboardSummary(restaurantId);
    res.json(summary);
  } catch (err) {
    console.error('[crm] Summary error:', err);
    res.status(500).json({ error: 'Failed to load CRM summary.' });
  }
});

app.get('/api/crm/customers', requireRbac('customer_management', 'view'), async (req, res) => {
  const restaurantId = typeof req.query.restaurantId === 'string' ? req.query.restaurantId.trim() : '';
  const actor = getCrmActor(req);
  if (!restaurantId || !canAccessRestaurant(actor, restaurantId)) {
    res.status(403).json({ error: 'Access denied for this restaurant.' });
    return;
  }
  try {
    const data = await listCrmCustomers({
      restaurantId,
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      segment: typeof req.query.segment === 'string' ? req.query.segment : undefined,
      marketingConsent: req.query.marketingConsent === 'granted' || req.query.marketingConsent === 'declined' ? req.query.marketingConsent : 'all',
      page: Number(req.query.page) || 1,
      pageSize: Number(req.query.pageSize) || 25,
    });
    res.json(data);
  } catch (err) {
    console.error('[crm] List customers error:', err);
    res.status(500).json({ error: 'Failed to load customers.' });
  }
});

app.get('/api/crm/customers/export', requireRbac('customer_management', 'export'), async (req, res) => {
  const restaurantId = typeof req.query.restaurantId === 'string' ? req.query.restaurantId.trim() : '';
  const actor = getCrmActor(req);
  if (!restaurantId || !canAccessRestaurant(actor, restaurantId)) {
    res.status(403).json({ error: 'Access denied for this restaurant.' });
    return;
  }
  try {
    const { customers } = await listCrmCustomers({ restaurantId, page: 1, pageSize: 5000 });
    const header = ['Customer ID', 'Name', 'Country Code', 'Mobile', 'WhatsApp', 'Email', 'Segment', 'Orders', 'Total Spending', 'Loyalty Points', 'Transactional Consent', 'Marketing Consent', 'Suppressed'];
    const lines = [header.map(csvSafeCell).join(',')];
    for (const c of customers) {
      lines.push([
        c.id,
        c.customerName,
        c.countryCode,
        c.mobileE164,
        c.whatsappE164 || '',
        c.email || '',
        c.segment,
        c.totalOrders,
        c.totalSpending,
        c.loyaltyPoints,
        c.transactionalConsent ? 'granted' : 'not_granted',
        c.marketingConsent ? 'granted' : 'not_granted',
        c.suppressed ? 'yes' : 'no',
      ].map(csvSafeCell).join(','));
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="customers-${restaurantId}.csv"`);
    res.send(lines.join('\n'));
  } catch (err) {
    console.error('[crm] Export error:', err);
    res.status(500).json({ error: 'Failed to export customers.' });
  }
});

app.get('/api/crm/customers/:customerId', requireRbac('customer_management', 'view'), async (req, res) => {
  const restaurantId = typeof req.query.restaurantId === 'string' ? req.query.restaurantId.trim() : '';
  const actor = getCrmActor(req);
  if (!restaurantId || !canAccessRestaurant(actor, restaurantId)) {
    res.status(403).json({ error: 'Access denied for this restaurant.' });
    return;
  }
  try {
    const profile = await getCustomerProfile(restaurantId, req.params.customerId);
    if (!profile) {
      res.status(404).json({ error: 'Customer not found.' });
      return;
    }
    res.json(profile);
  } catch (err) {
    console.error('[crm] Customer profile error:', err);
    res.status(500).json({ error: 'Failed to load customer profile.' });
  }
});

app.patch('/api/crm/customers/:customerId', requireRbac('customer_management', 'edit'), async (req, res) => {
  const parsed = z.object({
    restaurantId: z.string().min(1).max(128),
    birthdayMmdd: z.string().max(10).nullable().optional(),
    notes: z.string().max(500).nullable().optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid customer profile payload.' });
    return;
  }
  const actor = getCrmActor(req);
  if (!canAccessRestaurant(actor, parsed.data.restaurantId)) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  const ok = await updateCustomerProfileFields(parsed.data.restaurantId, req.params.customerId, {
    birthdayMmdd: parsed.data.birthdayMmdd,
    notes: parsed.data.notes,
  });
  if (!ok) {
    res.status(404).json({ error: 'Customer not found.' });
    return;
  }
  res.json({ ok: true });
});

app.post('/api/crm/customers/:customerId/consent', requireRbac('customer_management', 'edit'), async (req, res) => {
  const parsed = z.object({
    restaurantId: z.string().min(1).max(128),
    consentType: z.enum(['transactional', 'marketing']),
    status: z.enum(['granted', 'withdrawn']),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid consent update payload.' });
    return;
  }
  const actor = getCrmActor(req);
  if (!canAccessRestaurant(actor, parsed.data.restaurantId)) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  const ok = await updateCustomerConsent({
    restaurantId: parsed.data.restaurantId,
    customerId: req.params.customerId,
    consentType: parsed.data.consentType,
    status: parsed.data.status,
    source: `admin:${actor.user.username}`,
  });
  if (!ok) {
    res.status(404).json({ error: 'Customer not found.' });
    return;
  }
  res.json({ ok: true });
});

app.post('/api/crm/customers/:customerId/loyalty/adjust', requireRbac('customer_management', 'edit'), async (req, res) => {
  const parsed = z.object({
    restaurantId: z.string().min(1).max(128),
    pointsDelta: z.number().int().min(-50_000).max(50_000).refine((v) => v !== 0),
    summary: z.string().min(2).max(200),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid loyalty adjustment payload.' });
    return;
  }
  const actor = getCrmActor(req);
  if (!canAccessRestaurant(actor, parsed.data.restaurantId)) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  const result = await adjustLoyaltyPoints({
    restaurantId: parsed.data.restaurantId,
    customerId: req.params.customerId,
    pointsDelta: parsed.data.pointsDelta,
    txType: 'manual_adjust',
    idempotencyKey: `manual:${req.params.customerId}:${Date.now()}:${crypto.randomBytes(3).toString('hex')}`,
    summary: parsed.data.summary,
    actorId: actor.user.id,
  });
  res.json(result);
});

app.get('/api/crm/loyalty/settings', requireRbac('customer_management', 'view'), async (req, res) => {
  const restaurantId = typeof req.query.restaurantId === 'string' ? req.query.restaurantId.trim() : '';
  const actor = getCrmActor(req);
  if (!restaurantId || !canAccessRestaurant(actor, restaurantId)) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  res.json(await getLoyaltySettings(restaurantId));
});

app.put('/api/crm/loyalty/settings', requireRbac('customer_management', 'edit'), async (req, res) => {
  const parsed = z.object({
    restaurantId: z.string().min(1).max(128),
    enabled: z.boolean(),
    spendUnitAmount: z.number().min(1).max(100_000),
    pointsPerUnit: z.number().int().min(1).max(1000),
    redeemPointsUnit: z.number().int().min(1).max(10_000),
    redeemDiscountAmount: z.number().min(1).max(100_000),
    minRedeemPoints: z.number().int().min(1).max(100_000),
    welcomeBonusPoints: z.number().int().min(0).max(10_000),
    milestoneOrderCount: z.number().int().min(0).max(100),
    milestoneBonusPoints: z.number().int().min(0).max(10_000),
    pointsExpiryDays: z.number().int().min(0).max(3650),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid loyalty settings payload.' });
    return;
  }
  const actor = getCrmActor(req);
  if (!canAccessRestaurant(actor, parsed.data.restaurantId)) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  const { restaurantId, ...rest } = parsed.data;
  res.json(await saveLoyaltySettings(restaurantId, rest, actor.user.id));
});

app.get('/api/crm/coupons', requireRbac('customer_management', 'view'), async (req, res) => {
  const restaurantId = typeof req.query.restaurantId === 'string' ? req.query.restaurantId.trim() : '';
  const actor = getCrmActor(req);
  if (!restaurantId || !canAccessRestaurant(actor, restaurantId)) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  res.json({ coupons: await listCoupons(restaurantId) });
});

app.post('/api/crm/coupons', requireRbac('customer_management', 'create'), async (req, res) => {
  const parsed = z.object({
    id: z.string().max(128).optional(),
    restaurantId: z.string().min(1).max(128),
    code: z.string().min(2).max(40),
    title: z.string().min(2).max(120),
    discountType: z.enum(['percent', 'flat']),
    discountValue: z.number().positive().max(100_000),
    minOrderAmount: z.number().min(0).max(1_000_000).default(0),
    maxDiscountAmount: z.number().positive().max(1_000_000).nullable().optional(),
    usageLimitTotal: z.number().int().positive().max(1_000_000).nullable().optional(),
    usageLimitPerCustomer: z.number().int().positive().max(100).default(1),
    validFromMs: z.number().nullable().optional(),
    validUntilMs: z.number().nullable().optional(),
    targetSegment: z.string().max(40).nullable().optional(),
    active: z.boolean().default(true),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid coupon payload.' });
    return;
  }
  const actor = getCrmActor(req);
  if (!canAccessRestaurant(actor, parsed.data.restaurantId)) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  const { restaurantId, ...rest } = parsed.data;
  const saved = await upsertCoupon(restaurantId, {
    ...rest,
    maxDiscountAmount: rest.maxDiscountAmount ?? null,
    usageLimitTotal: rest.usageLimitTotal ?? null,
    validFromMs: rest.validFromMs ?? null,
    validUntilMs: rest.validUntilMs ?? null,
    targetSegment: rest.targetSegment ?? null,
  });
  res.status(201).json({ coupon: saved });
});

app.delete('/api/crm/coupons/:couponId', requireRbac('customer_management', 'delete'), async (req, res) => {
  const restaurantId = typeof req.query.restaurantId === 'string' ? req.query.restaurantId.trim() : '';
  const actor = getCrmActor(req);
  if (!restaurantId || !canAccessRestaurant(actor, restaurantId)) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  await deleteCoupon(restaurantId, req.params.couponId);
  res.json({ ok: true });
});

app.get('/api/crm/consents', requireRbac('customer_management', 'view'), async (req, res) => {
  const restaurantId = typeof req.query.restaurantId === 'string' ? req.query.restaurantId.trim() : '';
  const actor = getCrmActor(req);
  if (!restaurantId || !canAccessRestaurant(actor, restaurantId)) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  res.json({ consents: await listRecentConsents(restaurantId, 150) });
});

app.get('/api/crm/whatsapp/settings', requireRbac('customer_management', 'view'), async (req, res) => {
  const restaurantId = typeof req.query.restaurantId === 'string' ? req.query.restaurantId.trim() : '';
  const actor = getCrmActor(req);
  if (!restaurantId || !canAccessRestaurant(actor, restaurantId)) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  res.json(await getWhatsappSettingsPublic(restaurantId));
});

app.put('/api/crm/whatsapp/settings', requireRbac('settings', 'edit'), async (req, res) => {
  const parsed = z.object({
    restaurantId: z.string().min(1).max(128),
    enabled: z.boolean(),
    phoneNumberId: z.string().max(80).default(''),
    wabaId: z.string().max(80).default(''),
    graphApiVersion: z.string().max(12).default('v22.0'),
    accessToken: z.string().max(1000).optional(),
    appSecret: z.string().max(300).optional(),
    webhookVerifyToken: z.string().max(300).optional(),
    clearAccessToken: z.boolean().optional(),
    clearAppSecret: z.boolean().optional(),
    clearWebhookVerifyToken: z.boolean().optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid WhatsApp settings payload.' });
    return;
  }
  const actor = getCrmActor(req);
  if (!canAccessRestaurant(actor, parsed.data.restaurantId)) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  const { restaurantId, ...rest } = parsed.data;
  res.json(await saveWhatsappSettings(restaurantId, rest, actor.user.id));
});

app.post('/api/crm/whatsapp/test-connection', requireRbac('settings', 'edit'), async (req, res) => {
  const restaurantId = typeof req.body?.restaurantId === 'string' ? req.body.restaurantId.trim() : '';
  const actor = getCrmActor(req);
  if (!restaurantId || !canAccessRestaurant(actor, restaurantId)) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  res.json(await testWhatsappConnection(restaurantId));
});

app.post('/api/crm/whatsapp/send-test', requireRbac('customer_management', 'approve'), async (req, res) => {
  const parsed = z.object({
    restaurantId: z.string().min(1).max(128),
    toPhone: z.string().min(8).max(24),
    templateName: z.string().min(1).max(80),
    languageCode: z.string().max(12).default('en'),
    bodyParameters: z.array(z.string().max(160)).max(6).optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid test message payload.' });
    return;
  }
  const actor = getCrmActor(req);
  if (!canAccessRestaurant(actor, parsed.data.restaurantId)) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  const result = await sendWhatsappTemplateMessage({
    restaurantId: parsed.data.restaurantId,
    toPhone: parsed.data.toPhone,
    messageCategory: 'transactional',
    eventKey: 'admin_test',
    templateName: parsed.data.templateName,
    languageCode: parsed.data.languageCode,
    bodyParameters: parsed.data.bodyParameters,
    idempotencyKey: `test:${Date.now()}:${crypto.randomBytes(3).toString('hex')}`,
    skipConsentCheckForTest: true,
  });
  res.json(result);
});

app.get('/api/crm/whatsapp/templates', requireRbac('customer_management', 'view'), async (req, res) => {
  const restaurantId = typeof req.query.restaurantId === 'string' ? req.query.restaurantId.trim() : '';
  const actor = getCrmActor(req);
  if (!restaurantId || !canAccessRestaurant(actor, restaurantId)) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  res.json({ templates: await listTemplates(restaurantId) });
});

app.post('/api/crm/whatsapp/templates', requireRbac('customer_management', 'edit'), async (req, res) => {
  const parsed = z.object({
    id: z.string().max(128).optional(),
    restaurantId: z.string().min(1).max(128),
    templateName: z.string().min(2).max(80),
    language: z.string().min(2).max(12).default('en'),
    category: z.enum(['UTILITY', 'MARKETING', 'AUTHENTICATION']),
    eventKey: z.string().max(60).nullable().optional(),
    bodyPreview: z.string().min(4).max(1000),
    variables: z.array(z.string().max(40)).max(10).default([]),
    approvalStatus: z.enum(['approved', 'pending', 'rejected']).default('pending'),
    active: z.boolean().default(true),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid template payload.' });
    return;
  }
  const actor = getCrmActor(req);
  if (!canAccessRestaurant(actor, parsed.data.restaurantId)) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  const { restaurantId, ...rest } = parsed.data;
  res.status(201).json({ template: await upsertTemplate(restaurantId, { ...rest, eventKey: rest.eventKey ?? null }) });
});

app.get('/api/crm/whatsapp/campaigns', requireRbac('customer_management', 'view'), async (req, res) => {
  const restaurantId = typeof req.query.restaurantId === 'string' ? req.query.restaurantId.trim() : '';
  const actor = getCrmActor(req);
  if (!restaurantId || !canAccessRestaurant(actor, restaurantId)) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  res.json({ campaigns: await listCampaigns(restaurantId) });
});

app.post('/api/crm/whatsapp/campaigns/estimate', requireRbac('customer_management', 'view'), async (req, res) => {
  const parsed = z.object({
    restaurantId: z.string().min(1).max(128),
    segments: z.array(z.string().max(40)).max(10).optional(),
    minSpend: z.number().min(0).optional(),
    minOrders: z.number().int().min(0).optional(),
    inactiveDays: z.number().int().min(0).optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid audience filter.' });
    return;
  }
  const actor = getCrmActor(req);
  if (!canAccessRestaurant(actor, parsed.data.restaurantId)) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  const { restaurantId, ...filter } = parsed.data;
  const audience = await estimateCampaignAudience(restaurantId, filter);
  res.json({ count: audience.length });
});

app.post('/api/crm/whatsapp/campaigns', requireRbac('customer_management', 'create'), async (req, res) => {
  const parsed = z.object({
    restaurantId: z.string().min(1).max(128),
    name: z.string().min(2).max(120),
    campaignType: z.string().min(2).max(50),
    templateId: z.string().max(128).nullable().optional(),
    segmentFilter: z.object({
      segments: z.array(z.string().max(40)).max(10).optional(),
      minSpend: z.number().min(0).optional(),
      minOrders: z.number().int().min(0).optional(),
      inactiveDays: z.number().int().min(0).optional(),
    }).default({}),
    scheduledForMs: z.number().nullable().optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid campaign payload.' });
    return;
  }
  const actor = getCrmActor(req);
  if (!canAccessRestaurant(actor, parsed.data.restaurantId)) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  const campaign = await createCampaign(parsed.data.restaurantId, {
    name: parsed.data.name,
    campaignType: parsed.data.campaignType,
    templateId: parsed.data.templateId ?? null,
    segmentFilter: parsed.data.segmentFilter,
    scheduledForMs: parsed.data.scheduledForMs ?? null,
    createdBy: actor.user.id,
  });
  res.status(201).json({ campaign });
});

app.post('/api/crm/whatsapp/campaigns/:campaignId/launch', requireRbac('customer_management', 'approve'), async (req, res) => {
  const restaurantId = typeof req.body?.restaurantId === 'string' ? req.body.restaurantId.trim() : '';
  const actor = getCrmActor(req);
  if (!restaurantId || !canAccessRestaurant(actor, restaurantId)) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  const campaigns = await listCampaigns(restaurantId);
  const campaign = campaigns.find((c) => c.id === req.params.campaignId);
  if (!campaign) {
    res.status(404).json({ error: 'Campaign not found.' });
    return;
  }
  const result = await launchMarketingCampaign(restaurantId, campaign, actor.user.id);
  res.json(result);
});

app.get('/api/crm/whatsapp/automation-rules', requireRbac('customer_management', 'view'), async (req, res) => {
  const restaurantId = typeof req.query.restaurantId === 'string' ? req.query.restaurantId.trim() : '';
  const actor = getCrmActor(req);
  if (!restaurantId || !canAccessRestaurant(actor, restaurantId)) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  res.json({ rules: await listAutomationRules(restaurantId) });
});

app.patch('/api/crm/whatsapp/automation-rules/:ruleId', requireRbac('customer_management', 'edit'), async (req, res) => {
  const parsed = z.object({
    restaurantId: z.string().min(1).max(128),
    enabled: z.boolean().optional(),
    templateId: z.string().max(128).nullable().optional(),
    cooldownHours: z.number().int().min(1).max(8760).optional(),
    maxPerCustomerPer30d: z.number().int().min(1).max(60).optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid automation rule payload.' });
    return;
  }
  const actor = getCrmActor(req);
  if (!canAccessRestaurant(actor, parsed.data.restaurantId)) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  const { restaurantId, ...patch } = parsed.data;
  const ok = await updateAutomationRule(restaurantId, req.params.ruleId, patch);
  if (!ok) {
    res.status(404).json({ error: 'Automation rule not found.' });
    return;
  }
  res.json({ ok: true });
});

app.get('/api/crm/whatsapp/messages', requireRbac('customer_management', 'view'), async (req, res) => {
  const restaurantId = typeof req.query.restaurantId === 'string' ? req.query.restaurantId.trim() : '';
  const actor = getCrmActor(req);
  if (!restaurantId || !canAccessRestaurant(actor, restaurantId)) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  res.json({ messages: await listMessageLogs(restaurantId, 150) });
});

app.get('/api/crm/whatsapp/suppression', requireRbac('customer_management', 'view'), async (req, res) => {
  const restaurantId = typeof req.query.restaurantId === 'string' ? req.query.restaurantId.trim() : '';
  const actor = getCrmActor(req);
  if (!restaurantId || !canAccessRestaurant(actor, restaurantId)) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  res.json({ suppression: await listSuppressionList(restaurantId) });
});

app.post('/api/crm/whatsapp/suppression', requireRbac('customer_management', 'edit'), async (req, res) => {
  const parsed = z.object({
    restaurantId: z.string().min(1).max(128),
    whatsappE164: z.string().min(8).max(24),
    reason: z.string().min(2).max(80).default('manual_opt_out'),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid suppression entry.' });
    return;
  }
  const actor = getCrmActor(req);
  if (!canAccessRestaurant(actor, parsed.data.restaurantId)) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  await addToSuppressionList(parsed.data.restaurantId, parsed.data.whatsappE164, parsed.data.reason, `admin:${actor.user.username}`);
  res.status(201).json({ ok: true });
});

app.delete('/api/crm/whatsapp/suppression', requireRbac('customer_management', 'edit'), async (req, res) => {
  const restaurantId = typeof req.query.restaurantId === 'string' ? req.query.restaurantId.trim() : '';
  const phone = typeof req.query.whatsappE164 === 'string' ? req.query.whatsappE164.trim() : '';
  const actor = getCrmActor(req);
  if (!restaurantId || !phone || !canAccessRestaurant(actor, restaurantId)) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  await removeFromSuppressionList(restaurantId, phone);
  res.json({ ok: true });
});

// ---------- Local SQLite Database REST API ----------
app.get('/api/local-db/status', (_req, res) => {
  res.json(getLocalDbStats());
});

app.get('/api/local-db/public-menu', (_req, res) => {
  const payload: Record<string, unknown[]> = {};
  for (const col of PUBLIC_MENU_COLLECTIONS) {
    payload[col] = listLocalDocs(col);
  }
  res.json(payload);
});

function requireLocalDbAuth(req: Request, res: Response) {
  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const uid = verifyRbacToken(token);
  const session = uid ? resolveEffectiveSession(uid) : null;
  if (!session || !session.user.active) {
    res.status(401).json({ error: 'Authentication required for local database access.' });
    return null;
  }
  return session;
}

function canWriteLocalCollection(
  session: NonNullable<ReturnType<typeof resolveEffectiveSession>>,
  collection: string,
  isDelete: boolean,
): boolean {
  if (session.isSuperAdmin) return true;
  if (collection === 'products' || collection === 'categories') {
    return (
      checkPermission(session, 'food_products', isDelete ? 'delete' : 'edit') ||
      checkPermission(session, 'food_products', 'create')
    );
  }
  if (collection === 'branches' || collection === 'restaurants') {
    return (
      checkPermission(session, 'branch_management', isDelete ? 'delete' : 'edit') ||
      checkPermission(session, 'restaurant_management', isDelete ? 'delete' : 'edit')
    );
  }
  return true;
}

app.get('/api/local-db/workspace', (req, res) => {
  const session = requireLocalDbAuth(req, res);
  if (!session) return;
  const advancedDocs = listLocalDocs<{ state?: unknown }>('advanced');
  const latestAdvanced = getLocalDoc<{ state?: unknown }>('advanced', 'default');
  res.json({
    restaurants: listLocalDocs('restaurants'),
    branches: listLocalDocs('branches'),
    categories: listLocalDocs('categories'),
    products: listLocalDocs('products'),
    tables: listLocalDocs('tables'),
    orders: listLocalDocs('orders'),
    serviceRequests: listLocalDocs('serviceRequests'),
    auditLogs: listLocalDocs('auditLogs'),
    advanced: latestAdvanced ?? advancedDocs[0] ?? null,
  });
});

app.put('/api/local-db/doc/:collection/:docId', (req, res) => {
  const session = requireLocalDbAuth(req, res);
  if (!session) return;
  const collection = req.params.collection.trim();
  const docId = req.params.docId.trim();
  if (!ALLOWED_LOCAL_COLLECTIONS.has(collection) || !docId || docId.length > 160) {
    res.status(400).json({ error: 'Invalid collection or document ID.' });
    return;
  }
  if (!canWriteLocalCollection(session, collection, false)) {
    res.status(403).json({ error: `Access denied for updating ${collection}.` });
    return;
  }
  const parsed = z.object({ data: z.unknown() }).safeParse(req.body);
  if (!parsed.success || parsed.data.data === undefined) {
    res.status(400).json({ error: 'Missing document data payload.' });
    return;
  }
  const ok = upsertLocalDoc(collection, docId, parsed.data.data);
  if (!ok) {
    res.status(500).json({ error: 'Failed to write document to local database.' });
    return;
  }
  if (isPostgresConfigured()) {
    void upsertPgDoc(collection, docId, parsed.data.data);
  }
  res.json({ ok: true, collection, docId });
});

app.delete('/api/local-db/doc/:collection/:docId', (req, res) => {
  const session = requireLocalDbAuth(req, res);
  if (!session) return;
  const collection = req.params.collection.trim();
  const docId = req.params.docId.trim();
  if (!ALLOWED_LOCAL_COLLECTIONS.has(collection) || !docId || docId.length > 160) {
    res.status(400).json({ error: 'Invalid collection or document ID.' });
    return;
  }
  if (!canWriteLocalCollection(session, collection, true)) {
    res.status(403).json({ error: `Access denied for deleting from ${collection}.` });
    return;
  }
  const ok = deleteLocalDoc(collection, docId);
  if (ok && isPostgresConfigured()) {
    void deletePgDoc(collection, docId);
  }
  res.json({ ok });
});

app.put('/api/local-db/collection/:collection', (req, res) => {
  const session = requireLocalDbAuth(req, res);
  if (!session) return;
  const collection = req.params.collection.trim();
  if (!ALLOWED_LOCAL_COLLECTIONS.has(collection)) {
    res.status(400).json({ error: 'Invalid collection name.' });
    return;
  }
  if (!canWriteLocalCollection(session, collection, false)) {
    res.status(403).json({ error: `Access denied for replacing ${collection}.` });
    return;
  }
  const parsed = z
    .object({
      items: z
        .array(
          z.object({
            id: z.string().min(1).max(160),
            data: z.unknown(),
          }),
        )
        .max(1000),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid collection items payload.' });
    return;
  }
  const ok = replaceLocalCollection(collection, parsed.data.items);
  if (!ok) {
    res.status(500).json({ error: 'Failed to save collection to local database.' });
    return;
  }
  res.json({ ok: true, collection, count: parsed.data.items.length });
});

app.post('/api/service-requests', rateLimit(30, 60_000), (req, res) => {
  const parsed = z
    .object({
      id: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
      restaurantId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
      tableId: z.string().min(1).max(128),
      tableNumber: z.string().min(1).max(20),
      type: z.enum(['waiter', 'call_waiter', 'water', 'bill', 'cutlery', 'issue', 'other']),
      note: z.string().max(240).default(''),
      status: z.enum(['open', 'acknowledged', 'resolved']).default('open'),
      createdBy: z.string().max(128).default('guest'),
      createdAtMs: z.number().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid service request payload.' });
    return;
  }
  const record = {
    ...parsed.data,
    createdAtMs: parsed.data.createdAtMs ?? Date.now(),
  };
  upsertLocalDoc('serviceRequests', record.id, record);

  if (record.type === 'bill') {
    const activeSess = getActiveSessionForTable(record.restaurantId, record.tableId);
    if (activeSess) {
      const updated = markSessionBillingRequested(activeSess.id, record.restaurantId);
      if (updated) broadcastRealtimeWsEvent(record.restaurantId, 'session:updated', updated);
    }
  }

  pushAndBroadcastNotification({
    restaurantId: record.restaurantId,
    eventType: record.type === 'bill' ? 'BILL_REQUESTED' : 'WAITER_CALLED',
    targetRole: record.type === 'bill' ? 'all' : 'waiter',
    tableNumber: record.tableNumber,
    title:
      record.type === 'bill'
        ? `Bill Requested · Table ${record.tableNumber}`
        : `Guest Request · Table ${record.tableNumber}`,
    message: record.note || `Table ${record.tableNumber} requested ${record.type.replace('_', ' ')}.`,
    dedupeKey: `SR:${record.id}`,
  });

  res.status(201).json({ request: record });
});

function requireAdminForBackup(req: Request, res: Response, orgId?: string) {
  const session = requireLocalDbAuth(req, res);
  if (!session) return null;
  if (!session.isSuperAdmin) {
    res.status(403).json({ error: 'Only Admin can manage backups, exports, and disaster recovery.' });
    return null;
  }
  if (orgId && orgId !== 'all' && !canAccessRestaurant(session, orgId)) {
    res.status(403).json({ error: 'Access denied for requested organization.' });
    return null;
  }
  return session;
}

function parseCsvListParam(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 50);
}

// DR Dashboard telemetry (last/next backup, vault storage, DB integrity, alerts, restore history, policy)
app.get('/api/local-db/dr/dashboard', (req, res) => {
  const orgId = typeof req.query.orgId === 'string' && req.query.orgId.trim() ? req.query.orgId.trim() : 'all';
  const session = requireAdminForBackup(req, res, orgId);
  if (!session) return;
  res.json(getBackupDashboardTelemetry(orgId));
});

app.get('/api/local-db/dr/policy', (req, res) => {
  const session = requireAdminForBackup(req, res);
  if (!session) return;
  res.json({ policy: getRetentionPolicy() });
});

app.put('/api/local-db/dr/policy', (req, res) => {
  const session = requireAdminForBackup(req, res);
  if (!session) return;
  const parsed = z
    .object({
      daily: z.number().int().min(1).max(90).optional(),
      weekly: z.number().int().min(1).max(52).optional(),
      monthly: z.number().int().min(1).max(36).optional(),
      manual: z.number().int().min(1).max(100).optional(),
      safety: z.number().int().min(2).max(30).optional(),
      scheduledHourUtc: z.number().int().min(0).max(23).optional(),
      weeklyDayUtc: z.number().int().min(0).max(6).optional(),
      monthlyDayUtc: z.number().int().min(1).max(28).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid retention policy settings.' });
    return;
  }
  const policy = saveRetentionPolicy(parsed.data);
  logAccessAudit({
    actorUserId: session.user.id,
    actorEmail: session.user.email,
    actorRole: session.roles[0]?.name || 'Admin',
    restaurantId: 'global',
    action: 'local_db.retention_policy_updated',
    targetType: 'role',
    targetId: 'dr-policy',
    summary: `Updated retention policy (daily=${policy.daily}, weekly=${policy.weekly}, monthly=${policy.monthly}).`,
  });
  res.json({ policy });
});

app.post('/api/local-db/dr/alerts/:id/acknowledge', (req, res) => {
  const session = requireAdminForBackup(req, res);
  if (!session) return;
  const ok = acknowledgeBackupAlert(req.params.id.trim(), session.user.email);
  if (!ok) {
    res.status(404).json({ error: 'Alert not found.' });
    return;
  }
  res.json({ ok: true });
});

// Issue short-lived (5 min) HMAC-signed secure download link
app.post('/api/local-db/dr/signed-link', (req, res) => {
  const preAuth = requireAdminForBackup(req, res);
  if (!preAuth) return;
  const parsed = z
    .object({
      kind: z.enum(['snapshot', 'export']),
      snapshotId: z.string().min(4).max(100).optional(),
      orgId: z.string().min(1).max(128).optional(),
      branchIds: z.array(z.string().min(1).max(128)).max(50).optional(),
      modules: z.array(z.string().min(1).max(64)).max(20).optional(),
      includeRoles: z.boolean().optional(),
      includePermissions: z.boolean().optional(),
      format: z.enum(['json', 'csv', 'zip', 'sqlite']),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid signed link request.' });
    return;
  }
  const orgId = parsed.data.orgId?.trim() || 'all';
  const session = requireAdminForBackup(req, res, orgId);
  if (!session) return;

  if (parsed.data.kind === 'snapshot') {
    if (!parsed.data.snapshotId) {
      res.status(400).json({ error: 'snapshotId is required for snapshot downloads.' });
      return;
    }
    const meta = getSnapshotMeta(parsed.data.snapshotId);
    if (!meta) {
      res.status(404).json({ error: 'Snapshot not found.' });
      return;
    }
    if (meta.orgId !== 'all' && !canAccessRestaurant(session, meta.orgId)) {
      res.status(403).json({ error: 'Access denied for snapshot organization.' });
      return;
    }
  }

  const { token, expiresAtMs } = createSignedDownloadToken({
    kind: parsed.data.kind,
    snapshotId: parsed.data.snapshotId,
    orgId,
    branchIds: parsed.data.branchIds || [],
    modules: (parsed.data.modules as (typeof ALL_BACKUP_MODULES)[number][]) || [...ALL_BACKUP_MODULES],
    includeRoles: parsed.data.includeRoles !== false,
    includePermissions: parsed.data.includePermissions !== false,
    format: parsed.data.format,
    actorUserId: session.user.id,
  });

  logAccessAudit({
    actorUserId: session.user.id,
    actorEmail: session.user.email,
    actorRole: session.roles[0]?.name || 'Admin',
    restaurantId: orgId === 'all' ? 'global' : orgId,
    action: 'local_db.signed_download_issued',
    targetType: 'role',
    targetId: parsed.data.snapshotId || 'export',
    summary: `Issued 5-min signed ${parsed.data.format.toUpperCase()} download link.`,
  });

  res.json({
    url: `/api/local-db/dr/download/${encodeURIComponent(token)}`,
    expiresAtMs,
  });
});

// Consume short-lived signed download token (no Bearer token leaked in query string)
app.get('/api/local-db/dr/download/:token', (req, res) => {
  const claims = verifySignedDownloadToken(req.params.token);
  if (!claims) {
    res.status(403).json({ error: 'Download link is invalid or has expired.' });
    return;
  }
  // Re-verify issuing actor is still an active Admin before streaming backup bytes
  const issuerSession = resolveEffectiveSession(claims.actorUserId);
  if (!issuerSession || !issuerSession.isSuperAdmin) {
    res.status(403).json({ error: 'Issuing account is no longer authorized to download backups.' });
    return;
  }
  const dateSlug = new Date().toISOString().slice(0, 10);

  if (claims.format === 'sqlite') {
    const temp = createTempSqliteSnapshot();
    if (!temp) {
      res.status(500).json({ error: 'Could not generate SQLite snapshot.' });
      return;
    }
    let cleaned = false;
    const cleanupOnce = () => {
      if (cleaned) return;
      cleaned = true;
      temp.cleanup();
    };
    res.on('finish', cleanupOnce);
    res.on('close', cleanupOnce);
    res.setHeader('Content-Type', 'application/vnd.sqlite3');
    res.setHeader('Content-Disposition', `attachment; filename="fyntric-${dateSlug}.sqlite"`);
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(temp.filePath, (err) => {
      if (err) cleanupOnce();
    });
    return;
  }

  let payload: BackupPayload;
  let baseName = `fyntric-${dateSlug}`;

  if (claims.kind === 'snapshot' && claims.snapshotId) {
    const snap = readStoredSnapshotPayload(claims.snapshotId);
    if (!snap) {
      res.status(404).json({ error: 'Snapshot not found or integrity verification failed.' });
      return;
    }
    payload = snap.payload;
    baseName = snap.meta.id;
  } else {
    payload = buildFilteredBackupPayload({
      orgId: claims.orgId,
      branchIds: claims.branchIds,
      modules: claims.modules,
      includeRoles: claims.includeRoles,
      includePermissions: claims.includePermissions,
      rbacSnapshot: claims.includeRoles || claims.includePermissions ? getSystemRbacSnapshot() : null,
    });
  }

  res.setHeader('Cache-Control', 'no-store');
  if (claims.format === 'zip') {
    const bytes = buildZipArchive(payload);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${baseName}-bundle.zip"`);
    res.send(Buffer.from(bytes));
    return;
  }
  if (claims.format === 'csv') {
    const bytes = buildCsvBundleZip(payload);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${baseName}-csv.zip"`);
    res.send(Buffer.from(bytes));
    return;
  }
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="${baseName}.json"`);
  res.json(payload);
});

app.get('/api/local-db/export', (req, res) => {
  const orgId = typeof req.query.orgId === 'string' && req.query.orgId.trim() ? req.query.orgId.trim() : 'all';
  const session = requireAdminForBackup(req, res, orgId);
  if (!session) return;
  const format = typeof req.query.format === 'string' ? req.query.format.trim().toLowerCase() : 'json';
  const branchIds = parseCsvListParam(req.query.branches);
  const modules = parseCsvListParam(req.query.modules);
  const includeRoles = req.query.includeRoles !== 'false';
  const includePermissions = req.query.includePermissions !== 'false';
  const dateSlug = new Date().toISOString().slice(0, 10);

  const payload = buildFilteredBackupPayload({
    orgId,
    branchIds,
    modules,
    includeRoles,
    includePermissions,
    rbacSnapshot: includeRoles || includePermissions ? getSnapshot(session) : null,
  });

  logAccessAudit({
    actorUserId: session.user.id,
    actorEmail: session.user.email,
    actorRole: session.roles[0]?.name || 'Admin',
    restaurantId: orgId === 'all' ? 'global' : orgId,
    action: `local_db.export_${format}`,
    targetType: 'role',
    targetId: 'sqlite',
    summary: `Exported ${format.toUpperCase()} backup (org=${orgId}, ${payload.scope.modules.length} modules${branchIds.length ? `, ${branchIds.length} branch(es)` : ', all branches'}).`,
  });

  res.setHeader('Cache-Control', 'no-store');
  if (format === 'zip') {
    const zipBytes = buildZipArchive(payload);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="fyntric-bundle-${dateSlug}.zip"`);
    res.send(Buffer.from(zipBytes));
    return;
  }

  if (format === 'csv') {
    const csvZip = buildCsvBundleZip(payload);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="fyntric-csv-${dateSlug}.zip"`);
    res.send(Buffer.from(csvZip));
    return;
  }

  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="fyntric-backup-${dateSlug}.json"`);
  res.json(payload);
});

app.get('/api/local-db/export/sqlite', (req, res) => {
  const session = requireAdminForBackup(req, res);
  if (!session) return;
  const temp = createTempSqliteSnapshot();
  if (!temp) {
    res.status(500).json({ error: 'Could not generate SQLite snapshot.' });
    return;
  }
  const dateSlug = new Date().toISOString().slice(0, 10);
  logAccessAudit({
    actorUserId: session.user.id,
    actorEmail: session.user.email,
    actorRole: session.roles[0]?.name || 'Admin',
    restaurantId: 'global',
    action: 'local_db.export_sqlite',
    targetType: 'role',
    targetId: 'sqlite',
    summary: 'Downloaded consistent raw SQLite database snapshot.',
  });
  let cleaned = false;
  const cleanupOnce = () => {
    if (cleaned) return;
    cleaned = true;
    temp.cleanup();
  };
  res.on('finish', cleanupOnce);
  res.on('close', cleanupOnce);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/vnd.sqlite3');
  res.setHeader('Content-Disposition', `attachment; filename="fyntric-${dateSlug}.sqlite"`);
  res.sendFile(temp.filePath, (err) => {
    if (err) cleanupOnce();
  });
});

// Legacy alias
app.get('/api/local-db/backup', (req, res) => {
  const session = requireAdminForBackup(req, res);
  if (!session) return;
  const payload = buildFilteredBackupPayload({
    orgId: 'all',
    includeRoles: true,
    includePermissions: true,
    rbacSnapshot: getSnapshot(session),
  });
  res.json(payload);
});

app.get('/api/local-db/snapshots', (req, res) => {
  const orgId = typeof req.query.orgId === 'string' && req.query.orgId.trim() ? req.query.orgId.trim() : 'all';
  const session = requireAdminForBackup(req, res, orgId);
  if (!session) return;
  const all = listSnapshotMeta(200);
  const filtered = orgId === 'all' ? all : all.filter((s) => s.orgId === orgId || s.orgId === 'all');
  res.json({
    snapshots: filtered,
    availableModules: ALL_BACKUP_MODULES,
    policy: getRetentionPolicy(),
  });
});

app.post('/api/local-db/snapshots', (req, res) => {
  const preAuth = requireAdminForBackup(req, res);
  if (!preAuth) return;
  const parsed = z
    .object({
      label: z.string().max(120).optional(),
      orgId: z.string().min(1).max(128).optional(),
      branchIds: z.array(z.string().min(1).max(128)).max(50).optional(),
      modules: z.array(z.string().min(1).max(64)).max(20).optional(),
      includeRoles: z.boolean().optional(),
      includePermissions: z.boolean().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid snapshot request payload.' });
    return;
  }
  const orgId = parsed.data.orgId?.trim() || 'all';
  const session = requireAdminForBackup(req, res, orgId);
  if (!session) return;

  try {
    const includeRoles = parsed.data.includeRoles !== false;
    const includePermissions = parsed.data.includePermissions !== false;
    const meta = createStoredSnapshot({
      label: parsed.data.label,
      triggerType: 'manual',
      orgId,
      branchIds: parsed.data.branchIds,
      modules: parsed.data.modules,
      includeRoles,
      includePermissions,
      rbacSnapshot: includeRoles || includePermissions ? getSnapshot(session) : null,
    });
    logAccessAudit({
      actorUserId: session.user.id,
      actorEmail: session.user.email,
      actorRole: session.roles[0]?.name || 'Admin',
      restaurantId: orgId === 'all' ? 'global' : orgId,
      action: 'local_db.snapshot_created',
      targetType: 'role',
      targetId: meta.id,
      summary: `Created encrypted snapshot "${meta.label}" (${meta.recordCount} records, org=${orgId}).`,
    });
    res.status(201).json({ snapshot: meta });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Snapshot creation failed.';
    createBackupAlert({
      id: `alt-snap-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
      severity: 'error',
      category: 'scheduled_backup',
      orgId,
      message: `Manual snapshot failed: ${msg}`,
      details: null,
      createdAtMs: Date.now(),
    });
    res.status(500).json({ error: msg });
  }
});

app.post('/api/local-db/snapshots/verify-all', (req, res) => {
  const orgId = typeof req.body?.orgId === 'string' ? req.body.orgId.trim() : 'all';
  const session = requireAdminForBackup(req, res, orgId);
  if (!session) return;
  const summary = verifyAllSnapshots(orgId);
  res.json(summary);
});

app.post('/api/local-db/snapshots/:id/verify', (req, res) => {
  const session = requireAdminForBackup(req, res);
  if (!session) return;
  const meta = getSnapshotMeta(req.params.id.trim());
  if (meta && meta.orgId !== 'all' && !canAccessRestaurant(session, meta.orgId)) {
    res.status(403).json({ error: 'Access denied for snapshot organization.' });
    return;
  }
  const result = verifySnapshotIntegrity(req.params.id.trim());
  if (result.status === 'missing') {
    res.status(404).json(result);
    return;
  }
  res.json(result);
});

app.get('/api/local-db/snapshots/:id/payload', (req, res) => {
  const targetOrgId = typeof req.query.targetOrgId === 'string' && req.query.targetOrgId.trim()
    ? req.query.targetOrgId.trim()
    : 'all';
  const session = requireAdminForBackup(req, res, targetOrgId);
  if (!session) return;
  const meta = getSnapshotMeta(req.params.id.trim());
  if (meta && meta.orgId !== 'all' && !canAccessRestaurant(session, meta.orgId)) {
    res.status(403).json({ error: 'Access denied for snapshot organization.' });
    return;
  }
  const result = readStoredSnapshotPayload(req.params.id.trim());
  if (!result) {
    res.status(404).json({ error: 'Snapshot not found or failed integrity verification.' });
    return;
  }
  res.json({
    snapshot: result.meta,
    preview: analyzeRestorePreview(result.payload, { targetOrgId }),
    payload: result.payload,
  });
});

app.get('/api/local-db/snapshots/:id/download', (req, res) => {
  const session = requireAdminForBackup(req, res);
  if (!session) return;
  const meta = getSnapshotMeta(req.params.id.trim());
  if (meta && meta.orgId !== 'all' && !canAccessRestaurant(session, meta.orgId)) {
    res.status(403).json({ error: 'Access denied for snapshot organization.' });
    return;
  }
  const result = readStoredSnapshotPayload(req.params.id.trim());
  if (!result) {
    res.status(404).json({ error: 'Snapshot not found or failed integrity verification.' });
    return;
  }
  const format = typeof req.query.format === 'string' ? req.query.format.trim().toLowerCase() : 'json';
  const baseName = result.meta.id;
  res.setHeader('Cache-Control', 'no-store');
  if (format === 'zip') {
    const bytes = buildZipArchive(result.payload);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${baseName}.zip"`);
    res.send(Buffer.from(bytes));
    return;
  }
  if (format === 'csv') {
    const bytes = buildCsvBundleZip(result.payload);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${baseName}-csv.zip"`);
    res.send(Buffer.from(bytes));
    return;
  }
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="${baseName}.json"`);
  res.json(result.payload);
});

app.delete('/api/local-db/snapshots/:id', (req, res) => {
  const session = requireAdminForBackup(req, res);
  if (!session) return;
  const id = req.params.id.trim();
  const meta = getSnapshotMeta(id);
  if (meta && meta.orgId !== 'all' && !canAccessRestaurant(session, meta.orgId)) {
    res.status(403).json({ error: 'Access denied for snapshot organization.' });
    return;
  }
  const ok = deleteStoredSnapshot(id);
  if (!ok) {
    res.status(404).json({ error: 'Snapshot not found.' });
    return;
  }
  logAccessAudit({
    actorUserId: session.user.id,
    actorEmail: session.user.email,
    actorRole: session.roles[0]?.name || 'Admin',
    restaurantId: 'global',
    action: 'local_db.snapshot_deleted',
    targetType: 'role',
    targetId: id,
    summary: `Deleted encrypted backup snapshot ${id}.`,
  });
  res.json({ ok: true });
});

app.post('/api/local-db/restore/preview', (req, res) => {
  const body = req.body as Record<string, unknown> | undefined;
  const rawPayload =
    body && body.payload && typeof body.payload === 'object' ? body.payload : req.body;
  const targetOrgId = typeof body?.targetOrgId === 'string' && body.targetOrgId.trim()
    ? body.targetOrgId.trim()
    : 'all';
  const session = requireAdminForBackup(req, res, targetOrgId);
  if (!session) return;
  const selectedBranchIds = Array.isArray(body?.branchIds)
    ? (body!.branchIds as unknown[]).filter((x): x is string => typeof x === 'string')
    : undefined;
  const mode = body?.mode === 'replace' ? 'replace' : 'merge';
  res.json({
    preview: analyzeRestorePreview(rawPayload, { targetOrgId, selectedBranchIds, mode }),
  });
});

app.post('/api/local-db/restore', (req, res) => {
  const body = req.body as Record<string, unknown> | undefined;
  const rawPayload =
    body && body.payload && typeof body.payload === 'object' ? body.payload : req.body;
  const targetOrgId = typeof body?.targetOrgId === 'string' && body.targetOrgId.trim()
    ? body.targetOrgId.trim()
    : 'all';
  const session = requireAdminForBackup(req, res, targetOrgId);
  if (!session) return;

  const mode: 'merge' | 'replace' = body?.mode === 'replace' ? 'replace' : 'merge';
  const selectedModules = Array.isArray(body?.modules)
    ? (body!.modules as unknown[]).filter((x): x is string => typeof x === 'string')
    : undefined;
  const branchIds = Array.isArray(body?.branchIds)
    ? (body!.branchIds as unknown[]).filter((x): x is string => typeof x === 'string')
    : undefined;
  const restoreRoles = Boolean(body?.restoreRoles);
  const restorePermissions =
    body?.restorePermissions === undefined ? restoreRoles : Boolean(body.restorePermissions);
  const sourceLabel =
    typeof body?.sourceLabel === 'string' && body.sourceLabel.trim()
      ? body.sourceLabel.trim()
      : 'Uploaded JSON backup';
  const sourceSnapshotId =
    typeof body?.sourceSnapshotId === 'string' ? body.sourceSnapshotId.trim() : null;

  const result = executeTransactionalRestore({
    payload: rawPayload,
    sourceLabel,
    sourceSnapshotId,
    targetOrgId,
    branchIds,
    modules: selectedModules,
    mode,
    restoreRoles,
    restorePermissions,
    actorUserId: session.user.id,
    actorEmail: session.user.email,
    rbacSnapshotForSafety: getSnapshot(session),
    onApplyRbac: (rbac, flags) => {
      const permByRole = new Map<string, PermissionKey[]>();
      if (flags.restorePermissions) {
        for (const rp of rbac.role_permissions || []) {
          const list = permByRole.get(rp.roleId) ?? [];
          list.push(rp.permissionKey);
          permByRole.set(rp.roleId, list);
        }
      }
      const roleSummary = hydrateRbacFromCloud(session, {
        roles: flags.restoreRoles ? rbac.roles : [],
        rolePermissions: flags.restorePermissions
          ? Array.from(permByRole.entries()).map(([roleId, permissions]) => ({
              roleId,
              permissions,
            }))
          : [],
      });
      const count = roleSummary.appliedRoles + roleSummary.appliedMatrices;
      if (count > 0) broadcastRbacUpdated('rbac:backup_restored');
      return count;
    },
  });

  logAccessAudit({
    actorUserId: session.user.id,
    actorEmail: session.user.email,
    actorRole: session.roles[0]?.name || 'Admin',
    restaurantId: targetOrgId === 'all' ? 'global' : targetOrgId,
    action: result.ok ? 'local_db.restored_verified' : `local_db.restore_${result.status}`,
    targetType: 'role',
    targetId: result.restoreHistoryId,
    summary: result.ok
      ? `Verified ${mode} restore (org=${targetOrgId}, +${result.inserted}/~${result.updated}/-${result.deleted}, safety=${result.safetySnapshotId}).`
      : `Restore ${result.status}: ${result.error || 'validation failed'}.`,
  });

  if (!result.ok) {
    res.status(result.status === 'rolled_back' ? 500 : 400).json(result);
    return;
  }
  hydrateLiveStateFromLocalDb();
  res.json(result);
});

// Automated daily, weekly, and monthly encrypted snapshot scheduler with failure alerts
function runScheduledBackups() {
  const now = new Date();
  const policy = getRetentionPolicy();
  const sysRbac = getSystemRbacSnapshot();

  const trySnap = (type: 'daily' | 'weekly' | 'monthly') => {
    try {
      if (hasScheduledSnapshot(type, 'all')) return;
      createStoredSnapshot({
        triggerType: type,
        orgId: 'all',
        includeRoles: true,
        includePermissions: true,
        rbacSnapshot: sysRbac,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Scheduled backup error.';
      console.warn(`[backup] Automatic ${type} snapshot failed:`, err);
      try {
        createBackupAlert({
          id: `alt-sched-${type}-${Date.now()}`,
          severity: 'error',
          category: 'scheduled_backup',
          orgId: 'all',
          message: `Automatic ${type} backup failed: ${msg}`,
          details: null,
          createdAtMs: Date.now(),
        });
      } catch {}
    }
  };

  trySnap('daily');
  if (now.getUTCDay() === policy.weeklyDayUtc) {
    trySnap('weekly');
  }
  if (now.getUTCDate() === policy.monthlyDayUtc) {
    trySnap('monthly');
  }
}

setTimeout(runScheduledBackups, 15_000).unref();
const dailyBackupTimer = setInterval(runScheduledBackups, 6 * 60 * 60 * 1000);
dailyBackupTimer.unref();

// ---------- Vite Dev / Static Production Middleware ----------
async function startServer() {
  let viteInstance: Awaited<ReturnType<typeof createViteServer>> | null = null;

  if (!isProduction) {
    let viteMiddleware: express.RequestHandler | null = null;
    let viteError: Error | null = null;
    const hmrDisabled = process.env.ENABLE_HMR !== 'true';
    if (hmrDisabled) {
      process.env.DISABLE_HMR = 'true';
    }
    const viteReady = createViteServer({
      server: {
        middlewareMode: true,
        hmr: hmrDisabled ? false : undefined,
        ws: hmrDisabled ? false : undefined,
        watch: hmrDisabled ? null : undefined,
      },
      appType: 'spa',
    })
      .then((vite) => {
        viteInstance = vite;
        viteMiddleware = vite.middlewares;
      })
      .catch((err: unknown) => {
        viteError = err instanceof Error ? err : new Error(String(err));
        console.error('Failed to initialize Vite dev middleware:', viteError);
      });

    app.use(async (req, res, next) => {
      if (req.path.startsWith('/api')) {
        next();
        return;
      }
      if (!viteMiddleware && !viteError) {
        await viteReady;
      }
      if (viteError) {
        res.status(500).send(`Vite middleware failed: ${viteError.message}`);
        return;
      }
      if (hmrDisabled && req.path === '/@vite/client' && viteInstance) {
        try {
          const transformed = await viteInstance.transformRequest('/@vite/client');
          if (transformed?.code) {
            const patched = transformed.code.replace(
              'transport.connect(createHMRHandler(handleMessage));',
              '/* HMR WebSocket disabled when middlewareMode runs without an attached WS server */',
            );
            res
              .status(200)
              .setHeader('Content-Type', 'application/javascript; charset=utf-8')
              .setHeader('Cache-Control', 'no-cache')
              .send(patched);
            return;
          }
        } catch {
          // Fall through to default Vite middleware on unexpected transform failure
        }
      }
      if (hmrDisabled && req.path === '/@vite-plugin-pwa/pwa-entry-point-loaded' && viteInstance) {
        try {
          const transformed = await viteInstance.transformRequest(req.path);
          if (transformed?.code) {
            const patched = transformed.code.replace(
              /import\.meta\.hot\.send\(\s*['"]vite-pwa-plugin:dev-ready['"]\s*\);?/,
              '/* skipped when HMR WebSocket is disabled */',
            );
            res
              .status(200)
              .setHeader('Content-Type', 'application/javascript; charset=utf-8')
              .setHeader('Cache-Control', 'no-cache')
              .send(patched);
            return;
          }
        } catch {
          // Fall through to default Vite middleware on unexpected transform failure
        }
      }
      if (viteMiddleware) {
        viteMiddleware(req, res, next);
        return;
      }
      next();
    });
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    const distAssets = path.resolve(distDir, 'src/assets');
    if (fs.existsSync(distAssets)) {
      app.use('/src/assets', express.static(distAssets));
    }
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`DineFlow server listening on http://localhost:${PORT}`);
  });
  attachLiveAiWebSockets(server);

  // Check for due scheduled WhatsApp campaigns every 60 seconds
  const scheduledCampaignTimer = setInterval(() => {
    void processDueScheduledCampaigns();
  }, 60_000);
  scheduledCampaignTimer.unref();

  const shutdown = () => {
    clearInterval(scheduledCampaignTimer);
    closeLocalDb();
    void closePostgresPool();
    server.close(() => {
      if (viteInstance) {
        viteInstance.close().finally(() => process.exit(0));
      } else {
        process.exit(0);
      }
    });
    setTimeout(() => process.exit(0), 2500).unref();
  };

  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

startServer().catch((err) => {
  console.error('Failed to start DineFlow server:', err);
  process.exit(1);
});
