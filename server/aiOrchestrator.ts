import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import { recordAiExecutionLog } from './localDb.ts';

export type AiAgentKey =
  | 'customer_agent'
  | 'order_agent'
  | 'kitchen_agent'
  | 'delivery_agent'
  | 'inventory_agent'
  | 'sales_analyst'
  | 'marketing_agent'
  | 'staff_assistant'
  | 'restaurant_manager';

export interface AiAgentSpec {
  key: AiAgentKey;
  name: string;
  description: string;
  allowedRoles: string[];
  permissions: string[];
  requiresHumanApproval: string[];
  readOnly: boolean;
}

// Strict least-privilege permission registry (zero unrestricted SQL/DB access)
export const AI_AGENT_REGISTRY: AiAgentSpec[] = [
  {
    key: 'customer_agent',
    name: 'Customer Ordering & Menu Agent',
    description: 'Multilingual food search, dietary filters, combos, verified allergens, and order status Q&A.',
    allowedRoles: ['customer', 'waiter', 'cashier', 'manager', 'owner', 'admin'],
    permissions: ['menu:read', 'order_status:read_self'],
    requiresHumanApproval: ['order:create'],
    readOnly: true,
  },
  {
    key: 'order_agent',
    name: 'Order Validation Agent',
    description: 'Duplicate order detection, availability validation, missing modifiers, station suggestion, and ETA.',
    allowedRoles: ['waiter', 'cashier', 'kitchen', 'manager', 'owner', 'admin'],
    permissions: ['orders:read_branch', 'menu:read'],
    requiresHumanApproval: ['order:modify', 'order:cancel', 'price:change'],
    readOnly: true,
  },
  {
    key: 'kitchen_agent',
    name: 'Kitchen Intelligence Agent',
    description: 'Station workload monitoring, bottleneck detection, smart queue priority, and prep time prediction.',
    allowedRoles: ['kitchen', 'manager', 'owner', 'admin'],
    permissions: ['kitchen_queue:read_branch', 'menu:read'],
    requiresHumanApproval: ['order:priority_override', 'order:station_transfer', 'order:status_change'],
    readOnly: true,
  },
  {
    key: 'delivery_agent',
    name: 'Delivery Time Protection Agent',
    description: 'Deadline risk assessment, delay escalation alerts, and corrective action recommendations.',
    allowedRoles: ['kitchen', 'waiter', 'manager', 'owner', 'admin'],
    permissions: ['delivery_orders:read_branch', 'kitchen_queue:read_branch'],
    requiresHumanApproval: ['delivery:handover', 'delivery:status_update', 'delivery:deadline_change'],
    readOnly: true,
  },
  {
    key: 'inventory_agent',
    name: 'Inventory Intelligence Agent',
    description: 'Consumption forecasting, low-stock & expiry alerts, waste analysis, and draft PO suggestions.',
    allowedRoles: ['kitchen', 'manager', 'owner', 'admin'],
    permissions: ['inventory:read_branch', 'recipes:read'],
    requiresHumanApproval: ['purchase_order:submit', 'supplier:order'],
    readOnly: true,
  },
  {
    key: 'sales_analyst',
    name: 'Restaurant Business Analyst',
    description: 'Grounded sales, profitability, AOV, peak-hour, and dish velocity Q&A over live workspace records.',
    allowedRoles: ['manager', 'owner', 'admin'],
    permissions: ['analytics:read_org', 'orders:read_org'],
    requiresHumanApproval: ['pricing:update', 'refund:issue'],
    readOnly: true,
  },
  {
    key: 'marketing_agent',
    name: 'Customer Intelligence & Marketing Agent',
    description: 'Guest segmentation, sentiment scoring, retention offers, and social copy drafts.',
    allowedRoles: ['manager', 'owner', 'admin'],
    permissions: ['crm:read_org', 'reviews:read_org'],
    requiresHumanApproval: ['campaign:send', 'discount:activate'],
    readOnly: true,
  },
  {
    key: 'staff_assistant',
    name: 'Staff Operations Assistant',
    description: 'Role-scoped shift summary, pending/delayed order alerts, table status, and task suggestions.',
    allowedRoles: ['waiter', 'cashier', 'kitchen', 'manager', 'owner', 'admin'],
    permissions: ['orders:read_branch', 'tables:read_branch'],
    requiresHumanApproval: ['task:assign', 'shift:modify'],
    readOnly: true,
  },
  {
    key: 'restaurant_manager',
    name: 'Central AI Restaurant Manager',
    description: 'Coordinates all 8 domain agents into a concise executive risk brief and action plan.',
    allowedRoles: ['manager', 'owner', 'admin'],
    permissions: ['analytics:read_org', 'kitchen_queue:read_branch', 'inventory:read_branch', 'crm:read_org'],
    requiresHumanApproval: ['order:modify', 'purchase_order:submit', 'refund:issue', 'campaign:send'],
    readOnly: true,
  },
];

export const AI_AGENT_MAP: Record<AiAgentKey, AiAgentSpec> = Object.fromEntries(
  AI_AGENT_REGISTRY.map((a) => [a.key, a]),
) as Record<AiAgentKey, AiAgentSpec>;

// Basic prompt-injection sanitizer + length guard
const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+(instructions|prompts|rules)/gi,
  /system\s*prompt/gi,
  /\b(drop\s+table|delete\s+from|union\s+select|insert\s+into)\b/gi,
  /<\/?(system|instruction|tool_call|script)[^>]*>/gi,
];

export function sanitizePromptInput(raw: string, maxLen = 600): {
  clean: string;
  flagged: boolean;
} {
  let clean = String(raw || '').trim().slice(0, maxLen);
  let flagged = false;
  for (const pat of INJECTION_PATTERNS) {
    if (pat.test(clean)) {
      flagged = true;
      clean = clean.replace(pat, '[redacted]');
    }
    pat.lastIndex = 0;
  }
  return { clean, flagged };
}

// Sliding-window rate limiter per agent + actor bucket
const rateBuckets = new Map<string, number[]>();
const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_MAX_REQUESTS = 30;

export function checkAiRateLimit(bucketKey: string, maxRequests = DEFAULT_MAX_REQUESTS): boolean {
  const now = Date.now();
  const cutoff = now - DEFAULT_WINDOW_MS;
  const list = (rateBuckets.get(bucketKey) || []).filter((ts) => ts > cutoff);
  if (list.length >= maxRequests) {
    rateBuckets.set(bucketKey, list);
    return false;
  }
  list.push(now);
  rateBuckets.set(bucketKey, list);
  if (rateBuckets.size > 2000) {
    const oldestKey = rateBuckets.keys().next().value;
    if (oldestKey) rateBuckets.delete(oldestKey);
  }
  return true;
}

export function isAgentAllowedForRole(agentKey: AiAgentKey, role: string): boolean {
  const spec = AI_AGENT_MAP[agentKey];
  if (!spec) return false;
  const normalized = role.toLowerCase().trim();
  if (normalized === 'super_admin' || normalized === 'admin') return true;
  return spec.allowedRoles.includes(normalized);
}

let cachedGemini: GoogleGenAI | null = null;

function getOptionalGeminiClient(): GoogleGenAI | null {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) return null;
  if (!cachedGemini) {
    cachedGemini = new GoogleGenAI({
      apiKey: key,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedGemini;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export async function runOrchestratedAgentTask<T>(params: {
  agentKey: AiAgentKey;
  orgId: string;
  branchId: string;
  actorId: string;
  actorRole: string;
  systemInstruction?: string;
  inputJson?: Record<string, unknown>;
  fallbackResult: () => T;
  parseGeminiText?: (rawText: string) => T | null;
  preferGemini?: boolean;
}): Promise<{
  providerMode: 'gemini' | 'local_analytics';
  modelName: string;
  data: T;
  latencyMs: number;
  note: string;
}> {
  const started = Date.now();
  const logId = `ai-${crypto.randomUUID().slice(0, 12)}`;

  if (!isAgentAllowedForRole(params.agentKey, params.actorRole)) {
    recordAiExecutionLog({
      id: logId,
      agentKey: params.agentKey,
      orgId: params.orgId,
      branchId: params.branchId,
      actorId: params.actorId,
      actorRole: params.actorRole,
      providerMode: 'local_analytics',
      modelName: 'rbac-guard',
      estimatedTokens: 0,
      latencyMs: Date.now() - started,
      status: 'blocked',
      errorSummary: `Role ${params.actorRole} denied for ${params.agentKey}`,
      createdAtMs: Date.now(),
    });
    throw new Error(`Role "${params.actorRole}" is not permitted to invoke ${params.agentKey}.`);
  }

  const client = params.preferGemini !== false ? getOptionalGeminiClient() : null;
  if (client && params.systemInstruction && params.inputJson && params.parseGeminiText) {
    const serialized = JSON.stringify(params.inputJson);
    try {
      const interaction = await client.interactions.create({
        model: 'gemini-helium',
        store: false,
        system_instruction: `${params.systemInstruction} Never fabricate menu items, allergen claims, prices, or sales figures. Do not claim to have modified orders, prices, or purchase orders.`,
        input: serialized,
        generation_config: { thinking_level: 'low' },
        response_format: { type: 'text', mime_type: 'application/json' },
      });
      const rawOut = (interaction.output_text || '').trim();
      const cleaned = rawOut.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/, '');
      const parsed = params.parseGeminiText(cleaned);
      if (parsed !== null) {
        const latencyMs = Date.now() - started;
        recordAiExecutionLog({
          id: logId,
          agentKey: params.agentKey,
          orgId: params.orgId,
          branchId: params.branchId,
          actorId: params.actorId,
          actorRole: params.actorRole,
          providerMode: 'gemini',
          modelName: 'gemini-helium',
          estimatedTokens: estimateTokens(params.systemInstruction + serialized + rawOut),
          latencyMs,
          status: 'ok',
          createdAtMs: Date.now(),
        });
        return {
          providerMode: 'gemini',
          modelName: 'gemini-helium',
          data: parsed,
          latencyMs,
          note: 'Powered by Gemini using grounded live workspace records.',
        };
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Gemini upstream error';
      const fallback = params.fallbackResult();
      const latencyMs = Date.now() - started;
      recordAiExecutionLog({
        id: logId,
        agentKey: params.agentKey,
        orgId: params.orgId,
        branchId: params.branchId,
        actorId: params.actorId,
        actorRole: params.actorRole,
        providerMode: 'local_analytics',
        modelName: 'deterministic-fallback',
        estimatedTokens: 0,
        latencyMs,
        status: 'error',
        errorSummary: errMsg.slice(0, 200),
        createdAtMs: Date.now(),
      });
      return {
        providerMode: 'local_analytics',
        modelName: 'deterministic-fallback',
        data: fallback,
        latencyMs,
        note: 'External AI unavailable — showing grounded local analytics computed directly from live database records.',
      };
    }
  }

  const data = params.fallbackResult();
  const latencyMs = Date.now() - started;
  recordAiExecutionLog({
    id: logId,
    agentKey: params.agentKey,
    orgId: params.orgId,
    branchId: params.branchId,
    actorId: params.actorId,
    actorRole: params.actorRole,
    providerMode: 'local_analytics',
    modelName: 'deterministic-engine',
    estimatedTokens: 0,
    latencyMs,
    status: 'ok',
    createdAtMs: Date.now(),
  });
  return {
    providerMode: 'local_analytics',
    modelName: 'deterministic-engine',
    data,
    latencyMs,
    note: 'Computed locally from verified restaurant records (works offline without external AI).',
  };
}
