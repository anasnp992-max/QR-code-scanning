import crypto from 'node:crypto';
import {
  addToSuppressionList,
  estimateCampaignAudience,
  getCustomerProfile,
  getWhatsappSettingsSecret,
  hasMessageBeenSent,
  isNumberSuppressed,
  listConfiguredWebhookRestaurants,
  listDueScheduledCampaigns,
  listTemplates,
  makeCustomerId,
  normalizeE164,
  recordCampaignRecipient,
  updateCampaignMetrics,
  updateMessageStatusByProviderId,
  updateWhatsappHealth,
  upsertMessageLog,
  type WhatsappCampaignRecord,
} from './crmStore.ts';

const META_GRAPH_HOST = 'graph.facebook.com';
const STOP_KEYWORDS = new Set(['stop', 'unsubscribe', 'opt out', 'optout', 'cancel', 'end', 'quit']);

function buildGraphUrl(version: string, resourcePath: string): string {
  const safeVersion = /^v\d+\.\d+$/.test(version) ? version : 'v22.0';
  const cleanPath = resourcePath.replace(/^\/+/, '');
  if (!/^[a-zA-Z0-9_/?=&.,-]+$/.test(cleanPath)) {
    throw new Error('Invalid Meta Graph API resource path.');
  }
  return `https://${META_GRAPH_HOST}/${safeVersion}/${cleanPath}`;
}

async function fetchWithRetry(url: string, init: RequestInit, maxAttempts = 3): Promise<Response> {
  let attempt = 0;
  let lastError: unknown;
  while (attempt < maxAttempts) {
    attempt++;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12_000);
      try {
        const res = await fetch(url, { ...init, signal: controller.signal });
        if ((res.status === 429 || res.status >= 500) && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt - 1)));
          continue;
        }
        return res;
      } finally {
        clearTimeout(timeout);
      }
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt - 1)));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('WhatsApp network request failed.');
}

function sanitizeMetaError(rawBody: string): string {
  try {
    const json = JSON.parse(rawBody) as { error?: { message?: string; code?: number } };
    const msg = json?.error?.message || 'Meta WhatsApp API error';
    const code = json?.error?.code;
    // Strip any accidental token-like strings
    const scrubbed = msg.replace(/EAA[A-Za-z0-9]+/g, '[redacted]');
    return code ? `Meta error ${code}: ${scrubbed}`.slice(0, 220) : scrubbed.slice(0, 220);
  } catch {
    return rawBody.replace(/EAA[A-Za-z0-9]+/g, '[redacted]').slice(0, 220);
  }
}

export async function testWhatsappConnection(restaurantId: string): Promise<{
  ok: boolean;
  status: string;
  displayPhoneNumber?: string;
  verifiedName?: string;
  qualityRating?: string;
}> {
  const cfg = await getWhatsappSettingsSecret(restaurantId);
  if (!cfg.phoneNumberId || !cfg.accessToken) {
    const status = 'not_configured';
    await updateWhatsappHealth(restaurantId, status);
    return { ok: false, status };
  }
  try {
    const url = buildGraphUrl(
      cfg.graphApiVersion,
      `${encodeURIComponent(cfg.phoneNumberId)}?fields=display_phone_number,verified_name,quality_rating`,
    );
    const res = await fetchWithRetry(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${cfg.accessToken}` },
    }, 2);
    const text = await res.text();
    if (!res.ok) {
      const errSummary = sanitizeMetaError(text);
      await updateWhatsappHealth(restaurantId, `error: ${errSummary}`);
      return { ok: false, status: errSummary };
    }
    const json = JSON.parse(text) as {
      display_phone_number?: string;
      verified_name?: string;
      quality_rating?: string;
    };
    const status = `connected${json.display_phone_number ? ` (${json.display_phone_number})` : ''}`;
    await updateWhatsappHealth(restaurantId, status);
    return {
      ok: true,
      status,
      displayPhoneNumber: json.display_phone_number,
      verifiedName: json.verified_name,
      qualityRating: json.quality_rating,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Connection failed.';
    await updateWhatsappHealth(restaurantId, `error: ${msg}`);
    return { ok: false, status: msg };
  }
}

export async function sendWhatsappTemplateMessage(params: {
  restaurantId: string;
  toPhone: string;
  customerId?: string | null;
  orderId?: string | null;
  campaignId?: string | null;
  messageCategory: 'transactional' | 'marketing';
  eventKey?: string | null;
  templateName: string;
  languageCode?: string;
  bodyParameters?: string[];
  idempotencyKey: string;
  skipConsentCheckForTest?: boolean;
}): Promise<{ ok: boolean; status: string; providerMessageId?: string; error?: string }> {
  const toE164 = normalizeE164(params.toPhone);
  if (toE164.length < 8) {
    return { ok: false, status: 'invalid_number', error: 'Invalid WhatsApp phone number.' };
  }

  // Idempotency guard
  if (!params.skipConsentCheckForTest && await hasMessageBeenSent(params.restaurantId, params.idempotencyKey)) {
    return { ok: true, status: 'duplicate_skipped' };
  }

  // Mandatory suppression & consent check immediately before sending
  if (!params.skipConsentCheckForTest && params.messageCategory === 'marketing') {
    if (await isNumberSuppressed(params.restaurantId, toE164)) {
      await upsertMessageLog({
        restaurantId: params.restaurantId,
        customerId: params.customerId,
        orderId: params.orderId,
        campaignId: params.campaignId,
        messageCategory: 'marketing',
        eventKey: params.eventKey,
        templateName: params.templateName,
        toE164,
        status: 'suppressed',
        idempotencyKey: params.idempotencyKey,
        errorSummary: 'Recipient is on the marketing suppression list.',
      });
      return { ok: false, status: 'suppressed', error: 'Recipient opted out.' };
    }
    if (params.customerId) {
      const profile = await getCustomerProfile(params.restaurantId, params.customerId);
      if (!profile?.customer.marketingConsent) {
        await upsertMessageLog({
          restaurantId: params.restaurantId,
          customerId: params.customerId,
          campaignId: params.campaignId,
          messageCategory: 'marketing',
          eventKey: params.eventKey,
          templateName: params.templateName,
          toE164,
          status: 'blocked_no_consent',
          idempotencyKey: params.idempotencyKey,
          errorSummary: 'Customer has not opted in to marketing messages.',
        });
        return { ok: false, status: 'blocked_no_consent', error: 'No marketing opt-in recorded.' };
      }
    }
  }

  const cfg = await getWhatsappSettingsSecret(params.restaurantId);
  if (!cfg.enabled || !cfg.phoneNumberId || !cfg.accessToken) {
    await upsertMessageLog({
      restaurantId: params.restaurantId,
      customerId: params.customerId,
      orderId: params.orderId,
      campaignId: params.campaignId,
      messageCategory: params.messageCategory,
      eventKey: params.eventKey,
      templateName: params.templateName,
      toE164,
      status: 'skipped_not_configured',
      idempotencyKey: params.idempotencyKey,
      errorSummary: 'Meta WhatsApp Business API credentials not enabled yet.',
    });
    return {
      ok: false,
      status: 'skipped_not_configured',
      error: 'Meta WhatsApp Business API is not configured or enabled yet.',
    };
  }

  const recipientDigits = toE164.replace(/\D/g, '');
  const components = params.bodyParameters && params.bodyParameters.length > 0
    ? [
        {
          type: 'body',
          parameters: params.bodyParameters.map((val) => ({
            type: 'text',
            text: String(val).slice(0, 180),
          })),
        },
      ]
    : [];

  const body = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: recipientDigits,
    type: 'template',
    template: {
      name: params.templateName,
      language: { code: params.languageCode || 'en' },
      ...(components.length > 0 ? { components } : {}),
    },
  };

  try {
    const url = buildGraphUrl(cfg.graphApiVersion, `${encodeURIComponent(cfg.phoneNumberId)}/messages`);
    const res = await fetchWithRetry(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    }, 3);
    const text = await res.text();
    if (!res.ok) {
      const errSummary = sanitizeMetaError(text);
      await upsertMessageLog({
        restaurantId: params.restaurantId,
        customerId: params.customerId,
        orderId: params.orderId,
        campaignId: params.campaignId,
        messageCategory: params.messageCategory,
        eventKey: params.eventKey,
        templateName: params.templateName,
        toE164,
        status: 'failed',
        attemptCount: 3,
        idempotencyKey: params.idempotencyKey,
        errorSummary: errSummary,
      });
      return { ok: false, status: 'failed', error: errSummary };
    }
    const json = JSON.parse(text) as { messages?: { id?: string }[] };
    const providerMessageId = json.messages?.[0]?.id || undefined;
    await upsertMessageLog({
      restaurantId: params.restaurantId,
      customerId: params.customerId,
      orderId: params.orderId,
      campaignId: params.campaignId,
      messageCategory: params.messageCategory,
      eventKey: params.eventKey,
      templateName: params.templateName,
      toE164,
      providerMessageId: providerMessageId ?? null,
      status: 'sent',
      idempotencyKey: params.idempotencyKey,
      errorSummary: null,
    });
    return { ok: true, status: 'sent', providerMessageId };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Meta API request failed.';
    await upsertMessageLog({
      restaurantId: params.restaurantId,
      customerId: params.customerId,
      orderId: params.orderId,
      campaignId: params.campaignId,
      messageCategory: params.messageCategory,
      eventKey: params.eventKey,
      templateName: params.templateName,
      toE164,
      status: 'failed',
      idempotencyKey: params.idempotencyKey,
      errorSummary: msg,
    });
    return { ok: false, status: 'failed', error: msg };
  }
}

export async function dispatchOrderLifecycleWhatsapp(params: {
  restaurantId: string;
  restaurantName?: string;
  orderId: string;
  orderNumber: string;
  orderType?: 'dine_in' | 'takeaway' | 'delivery';
  customerName: string;
  customerPhone?: string;
  customerCountryCode?: string;
  customerWhatsapp?: string;
  whatsappUpdatesConsent?: boolean;
  totalAmount: number;
  estimatedPrepMinutes?: number;
  waiterName?: string;
  driverName?: string;
  pickupPin?: string;
  pickupSlot?: string;
  eventKey:
    | 'order_confirmed'
    | 'order_accepted'
    | 'food_preparing'
    | 'prep_time_updated'
    | 'food_ready'
    | 'order_completed'
    | 'payment_confirmed'
    | 'delivery_out_for_delivery'
    | 'delivery_delivered'
    | 'takeaway_ready_for_pickup'
    | 'takeaway_picked_up';
}): Promise<void> {
  if (!params.whatsappUpdatesConsent) return;
  const rawPhone = params.customerWhatsapp || params.customerPhone;
  if (!rawPhone) return;
  const toE164 = normalizeE164(rawPhone, params.customerCountryCode || '+91');
  if (toE164.length < 8) return;
  const customerId = makeCustomerId(params.restaurantId, normalizeE164(params.customerPhone || rawPhone, params.customerCountryCode || '+91'));

  const templates = await listTemplates(params.restaurantId);
  const tpl = templates.find((t) => t.eventKey === params.eventKey && t.active);
  const templateName = tpl?.templateName || params.eventKey;

  let bodyParameters: string[] = [];
  if (params.eventKey === 'order_confirmed') {
    const typeLabel = params.orderType === 'delivery' ? 'Delivery' : params.orderType === 'takeaway' ? 'Takeaway' : 'Dine-In';
    const extra = params.orderType === 'takeaway' && params.pickupPin ? ` (Pickup PIN: ${params.pickupPin})` : '';
    bodyParameters = [params.customerName, `${params.orderNumber} [${typeLabel}]${extra}`, params.restaurantName || 'Restaurant', String(params.totalAmount)];
  } else if (params.eventKey === 'order_accepted' || params.eventKey === 'prep_time_updated') {
    bodyParameters = [params.customerName, params.orderNumber, String(params.estimatedPrepMinutes || 20)];
  } else if (params.eventKey === 'food_preparing') {
    bodyParameters = [params.customerName, params.orderNumber];
  } else if (params.eventKey === 'food_ready') {
    bodyParameters = [params.customerName, params.orderNumber, params.waiterName || 'Your waiter'];
  } else if (params.eventKey === 'delivery_out_for_delivery') {
    bodyParameters = [params.customerName, params.orderNumber, params.driverName || 'Delivery partner'];
  } else if (params.eventKey === 'delivery_delivered') {
    bodyParameters = [params.customerName, params.orderNumber, params.restaurantName || 'Restaurant'];
  } else if (params.eventKey === 'takeaway_ready_for_pickup') {
    bodyParameters = [params.customerName, params.orderNumber, params.pickupPin || 'Counter', params.pickupSlot || 'ASAP'];
  } else if (params.eventKey === 'takeaway_picked_up') {
    bodyParameters = [params.customerName, params.orderNumber, params.restaurantName || 'Restaurant'];
  } else if (params.eventKey === 'order_completed' || params.eventKey === 'payment_confirmed') {
    bodyParameters = [params.restaurantName || 'Restaurant', params.customerName, params.orderNumber, String(params.totalAmount), params.eventKey === 'payment_confirmed' ? 'paid' : 'earned'];
  }

  const idempotencyKey =
    params.eventKey === 'prep_time_updated'
      ? `order:${params.orderId}:eta:${params.estimatedPrepMinutes || 0}`
      : `order:${params.orderId}:${params.eventKey}`;

  await sendWhatsappTemplateMessage({
    restaurantId: params.restaurantId,
    toPhone: toE164,
    customerId,
    orderId: params.orderId,
    messageCategory: 'transactional',
    eventKey: params.eventKey,
    templateName,
    languageCode: tpl?.language || 'en',
    bodyParameters,
    idempotencyKey,
  });
}

export async function launchMarketingCampaign(
  restaurantId: string,
  campaign: WhatsappCampaignRecord,
  actorId: string,
): Promise<{ sent: number; failed: number; skipped: number }> {
  const templates = await listTemplates(restaurantId);
  const tpl = templates.find((t) => t.id === campaign.templateId);
  const templateName = tpl?.templateName || 'welcome_offer';
  const audience = await estimateCampaignAudience(restaurantId, campaign.segmentFilter);

  let sent = 0;
  let failed = 0;
  let skipped = 0;

  await updateCampaignMetrics(restaurantId, campaign.id, {
    status: 'sending',
    approvedBy: actorId,
    launchedAtMs: Date.now(),
  });

  for (const customer of audience) {
    if (!customer.whatsappE164 || !customer.marketingConsent || customer.suppressed) {
      skipped++;
      continue;
    }
    const result = await sendWhatsappTemplateMessage({
      restaurantId,
      toPhone: customer.whatsappE164,
      customerId: customer.id,
      campaignId: campaign.id,
      messageCategory: 'marketing',
      eventKey: 'campaign',
      templateName,
      languageCode: tpl?.language || 'en',
      bodyParameters: [customer.customerName],
      idempotencyKey: `cmp:${campaign.id}:${customer.id}`,
    });
    await recordCampaignRecipient({
      restaurantId,
      campaignId: campaign.id,
      customerId: customer.id,
      whatsappE164: customer.whatsappE164,
      status: result.ok ? 'sent' : result.status,
      providerMessageId: result.providerMessageId ?? null,
      errorMessage: result.error ?? null,
    });
    if (result.ok && result.status === 'sent') sent++;
    else if (result.status === 'duplicate_skipped' || result.status === 'suppressed' || result.status === 'blocked_no_consent') skipped++;
    else failed++;
  }

  await updateCampaignMetrics(restaurantId, campaign.id, {
    status: failed > 0 && sent === 0 ? 'failed' : 'completed',
    sentCount: sent,
    failedCount: failed,
  });

  return { sent, failed, skipped };
}

export async function verifyWebhookChallenge(verifyToken: string): Promise<boolean> {
  if (!verifyToken) return false;
  const envToken = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN?.trim();
  const candidates: string[] = [];
  if (envToken) candidates.push(envToken);
  const allCfg = await listConfiguredWebhookRestaurants();
  for (const c of allCfg) {
    if (c.webhookVerifyToken) candidates.push(c.webhookVerifyToken);
  }
  const incomingBuf = Buffer.from(verifyToken, 'utf8');
  for (const expected of candidates) {
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (incomingBuf.length === expectedBuf.length && crypto.timingSafeEqual(incomingBuf, expectedBuf)) {
      return true;
    }
  }
  return false;
}

export async function verifyWebhookSignature(rawBody: Buffer | undefined, signatureHeader: string | undefined): Promise<{ valid: boolean; matchedRestaurantId: string | null }> {
  if (!rawBody || !signatureHeader || !signatureHeader.startsWith('sha256=')) {
    return { valid: false, matchedRestaurantId: null };
  }
  const incomingHex = signatureHeader.slice(7).trim();
  const incomingBuf = Buffer.from(incomingHex, 'utf8');
  const allCfg = await listConfiguredWebhookRestaurants();

  for (const c of allCfg) {
    if (!c.appSecret) continue;
    const expectedHex = crypto.createHmac('sha256', c.appSecret).update(rawBody).digest('hex');
    const expectedBuf = Buffer.from(expectedHex, 'utf8');
    if (incomingBuf.length === expectedBuf.length && crypto.timingSafeEqual(incomingBuf, expectedBuf)) {
      return { valid: true, matchedRestaurantId: c.restaurantId };
    }
  }
  return { valid: false, matchedRestaurantId: null };
}

export async function processWhatsappWebhookPayload(payload: any, matchedRestaurantId: string | null): Promise<void> {
  const entries = Array.isArray(payload?.entry) ? payload.entry : [];
  const allCfg = await listConfiguredWebhookRestaurants();

  for (const entry of entries) {
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const change of changes) {
      const value = change?.value || {};
      const phoneNumberId = value?.metadata?.phone_number_id ? String(value.metadata.phone_number_id) : '';
      const cfgMatch = allCfg.find((c) => c.phoneNumberId && c.phoneNumberId === phoneNumberId);
      const restaurantId = matchedRestaurantId || cfgMatch?.restaurantId || allCfg[0]?.restaurantId || 'rest-fy-01';

      // Delivery / read / failed status callbacks
      const statuses = Array.isArray(value?.statuses) ? value.statuses : [];
      for (const s of statuses) {
        const msgId = s?.id ? String(s.id) : '';
        const status = s?.status ? String(s.status) : '';
        const errTitle = s?.errors?.[0]?.title || s?.errors?.[0]?.message || null;
        if (msgId && status) {
          await updateMessageStatusByProviderId(msgId, status, errTitle);
        }
      }

      // Inbound messages (STOP / UNSUBSCRIBE handling)
      const messages = Array.isArray(value?.messages) ? value.messages : [];
      for (const m of messages) {
        const fromDigits = m?.from ? String(m.from) : '';
        const fromE164 = normalizeE164(`+${fromDigits}`);
        const msgId = m?.id ? String(m.id) : crypto.randomBytes(6).toString('hex');
        const textBody = String(m?.text?.body || m?.button?.text || '').trim().toLowerCase();
        if (!fromE164) continue;

        await upsertMessageLog({
          restaurantId,
          direction: 'inbound',
          messageCategory: 'transactional',
          eventKey: 'inbound',
          toE164: fromE164,
          providerMessageId: msgId,
          status: 'received',
          idempotencyKey: `in:${msgId}`,
          errorSummary: textBody.slice(0, 120) || null,
        });

        if (STOP_KEYWORDS.has(textBody)) {
          await addToSuppressionList(restaurantId, fromE164, `inbound_keyword_${textBody.replace(/\s+/g, '_')}`, 'whatsapp_webhook');
        }
      }
    }
  }
}

let scheduledRunnerBusy = false;

export async function processDueScheduledCampaigns(): Promise<number> {
  if (scheduledRunnerBusy) return 0;
  scheduledRunnerBusy = true;
  let launched = 0;
  try {
    const due = await listDueScheduledCampaigns(Date.now());
    for (const campaign of due) {
      await launchMarketingCampaign(campaign.restaurantId, campaign, 'scheduler');
      launched++;
    }
  } catch (err) {
    console.warn('[whatsapp] Scheduled campaign check error:', err instanceof Error ? err.message : err);
  } finally {
    scheduledRunnerBusy = false;
  }
  return launched;
}
