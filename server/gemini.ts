import { GoogleGenAI } from '@google/genai';

const GEMINI_MODEL = 'gemini-helium';
const TRANSCRIBE_MODEL = 'gemini-3.5-transcribe';
const TTS_MODEL = 'gemini-3.8-flash-lite-tts';
const DECISION_MODEL = 'gemini-decision-2';

const FREE_CHAT_MODELS = new Set([
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
]);

let cachedAi: GoogleGenAI | null = null;
let cachedAudioAi: GoogleGenAI | null = null;
let cachedDecisionsAi: GoogleGenAI | null = null;
let cachedLiveAi: GoogleGenAI | null = null;

function requireGeminiApiKey(): string {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in Settings > Secrets.');
  }
  return apiKey;
}

function getClient(): GoogleGenAI {
  if (cachedAi) return cachedAi;
  cachedAi = new GoogleGenAI({
    apiKey: requireGeminiApiKey(),
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
  return cachedAi;
}

function getAudioClient(): GoogleGenAI {
  if (cachedAudioAi) return cachedAudioAi;
  // Audio transcription & TTS require v1beta on @google/genai >= 3.0.0.
  cachedAudioAi = new GoogleGenAI({
    apiKey: requireGeminiApiKey(),
    apiVersion: 'v1beta',
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
  return cachedAudioAi;
}

function getDecisionsClient(): GoogleGenAI {
  if (cachedDecisionsAi) return cachedDecisionsAi;
  // Decisions API requires v1beta on @google/genai >= 3.2.0.
  cachedDecisionsAi = new GoogleGenAI({
    apiKey: requireGeminiApiKey(),
    apiVersion: 'v1beta',
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
  return cachedDecisionsAi;
}

export function getLiveClient(): GoogleGenAI {
  if (cachedLiveAi) return cachedLiveAi;
  // Live API (BidiGenerateContent) requires v1beta on @google/genai >= 3.0.0.
  cachedLiveAi = new GoogleGenAI({
    apiKey: requireGeminiApiKey(),
    apiVersion: 'v1beta',
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
  return cachedLiveAi;
}

function parseJsonSafe<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  const trimmed = raw.trim().replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/, '');
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    return fallback;
  }
}

export async function transcribeVoiceAudio(params: {
  audioBase64: string;
  mimeType: string;
  language: 'en' | 'ml' | 'hi' | 'ar';
}): Promise<string> {
  const audioAi = getAudioClient();
  const langHints: Record<string, string> = {
    en: 'English (Indian/global restaurant menu terms)',
    ml: 'Malayalam (including Manglish/English dish names like Biriyani, Paneer, Pizza)',
    hi: 'Hindi (including Hinglish/English dish names)',
    ar: 'Arabic (including English/transliterated dish names)',
  };

  const normalizedMime = params.mimeType.split(';')[0].trim() || 'audio/webm';
  const interaction = await audioAi.interactions.create({
    model: TRANSCRIBE_MODEL,
    input: [
      {
        type: 'audio',
        data: params.audioBase64,
        mime_type: normalizedMime,
      },
      {
        type: 'text',
        text: `Transcribe this restaurant food order accurately. Expected language: ${langHints[params.language] || 'English'}. Return only the spoken words.`,
      },
    ],
    store: false,
  });

  return (interaction.output_text || '').trim();
}

export async function synthesizeVoiceReply(params: {
  text: string;
  language: 'en' | 'ml' | 'hi' | 'ar';
}): Promise<string | null> {
  const audioAi = getAudioClient();
  const localeMap: Record<string, string> = {
    en: 'en-US',
    ml: 'ml-IN',
    hi: 'hi-IN',
    ar: 'ar-SA',
  };
  const interaction = await audioAi.interactions.create({
    model: TTS_MODEL,
    input: [
      {
        type: 'text',
        text: params.text.slice(0, 320),
        annotations: [
          {
            type: 'speech_metadata',
            style: 'Warm, friendly restaurant server confirming a table order concisely',
          },
        ],
      },
    ],
    response_format: { type: 'audio' },
    generation_config: {
      speech_config: [
        {
          language: localeMap[params.language] || 'en-US',
          voice: 'Kore',
        },
      ],
    },
    store: false,
  });

  return interaction.output_audio?.data || null;
}

export async function generateVoiceOrderParse(params: {
  transcript: string;
  language: 'en' | 'ml' | 'hi' | 'ar';
  vegOnly?: boolean;
  menu: { id: string; name: string; price: number; isVeg: boolean }[];
}): Promise<{
  items: { productId: string; name: string; quantity: number; note?: string; matchedPhrase?: string }[];
  reply: string;
  detectedLanguage: string;
  cookingNotes?: string;
}> {
  const ai = getClient();
  const langNames: Record<string, string> = {
    en: 'English',
    ml: 'Malayalam',
    hi: 'Hindi',
    ar: 'Arabic',
  };

  const interaction = await ai.interactions.create({
    model: GEMINI_MODEL,
    store: false,
    system_instruction:
      'You are DineFlow multilingual voice ordering assistant. Match customer speech (in English, Malayalam, Hindi, or Arabic — including transliterated/romanized phrases like "randu chicken biriyani", "do butter chicken", "ek mango cooler") strictly to valid productIds from the provided menu JSON. Respect vegOnly if true (only match vegetarian items unless customer insists). Capture item-specific modifiers (e.g., "less spicy", "extra cheese", "no onion") in item.note, and general table requests in cookingNotes. Ignore unavailable items. Reply warmly in one short sentence in the customer language confirming what you matched or asking them to clarify.',
    input: JSON.stringify({
      preferredLanguage: langNames[params.language] || 'English',
      vegOnly: Boolean(params.vegOnly),
      transcript: params.transcript,
      menu: params.menu,
    }),
    generation_config: { thinking_level: 'low' },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          detectedLanguage: { type: 'string' },
          reply: { type: 'string' },
          cookingNotes: { type: 'string' },
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                productId: { type: 'string' },
                name: { type: 'string' },
                quantity: { type: 'integer' },
                note: { type: 'string' },
                matchedPhrase: { type: 'string' },
              },
              required: ['productId', 'name', 'quantity'],
            },
          },
        },
        required: ['detectedLanguage', 'reply', 'items'],
      },
    },
  });

  const parsed = parseJsonSafe<{
    items: { productId: string; name: string; quantity: number; note?: string; matchedPhrase?: string }[];
    reply: string;
    detectedLanguage: string;
    cookingNotes?: string;
  }>(interaction.output_text, {
    items: [],
    reply: 'Could not match menu items from that request. Please try again.',
    detectedLanguage: langNames[params.language] || 'English',
  });

  const validIds = new Set(params.menu.map((m) => m.id));
  parsed.items = (parsed.items || [])
    .filter((i) => validIds.has(i.productId) && i.quantity > 0 && i.quantity <= 20)
    .map((i) => ({ ...i, quantity: Math.max(1, Math.min(20, Math.round(i.quantity))) }));

  return parsed;
}

export async function generateFoodRecommendations(params: {
  menu: { id: string; name: string; category?: string; price: number; isVeg: boolean; description?: string }[];
  cartNames: string[];
  vegOnly: boolean;
  previousOrders?: string[];
  mode: 'discover' | 'upsell';
}): Promise<{
  headline: string;
  recommendations: { productId: string; name: string; reason: string; tag: string }[];
}> {
  const ai = getClient();
  const interaction = await ai.interactions.create({
    model: GEMINI_MODEL,
    store: false,
    system_instruction:
      params.mode === 'upsell'
        ? 'You are a restaurant upsell engine. Suggest 3 complementary dishes/beverages/desserts NOT already in the cart to increase order value and delight the guest. Return only valid productIds from the menu.'
        : 'You are a restaurant dining concierge. Recommend 3 dishes tailored to guest preferences, vegOnly setting, and past orders. Return only valid productIds from the menu.',
    input: JSON.stringify(params),
    generation_config: { thinking_level: 'low' },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          headline: { type: 'string' },
          recommendations: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                productId: { type: 'string' },
                name: { type: 'string' },
                reason: { type: 'string' },
                tag: { type: 'string' },
              },
              required: ['productId', 'name', 'reason', 'tag'],
            },
          },
        },
        required: ['headline', 'recommendations'],
      },
    },
  });

  const parsed = parseJsonSafe<{
    headline: string;
    recommendations: { productId: string; name: string; reason: string; tag: string }[];
  }>(interaction.output_text, { headline: 'Chef Picks', recommendations: [] });

  const validIds = new Set(params.menu.map((m) => m.id));
  parsed.recommendations = (parsed.recommendations || []).filter((r) => validIds.has(r.productId)).slice(0, 4);
  return parsed;
}

export async function askRestaurantAssistant(params: {
  question: string;
  context: Record<string, unknown>;
}): Promise<{ answer: string; actions: string[] }> {
  const ai = getClient();
  const interaction = await ai.interactions.create({
    model: GEMINI_MODEL,
    store: false,
    system_instruction:
      'You are DineFlow AI Restaurant Operating System Assistant for restaurant owners, managers, and franchisors. Give crisp, data-backed answers strictly using the provided metrics (revenue, orders, food cost, inventory, CRM, branches, staff). Do not invent figures not implied by the context; clearly label estimates. Return concise answer text and 2-3 actionable next steps.',
    input: JSON.stringify(params),
    generation_config: { thinking_level: 'low' },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          answer: { type: 'string' },
          actions: { type: 'array', items: { type: 'string' } },
        },
        required: ['answer', 'actions'],
      },
    },
  });

  return parseJsonSafe<{ answer: string; actions: string[] }>(interaction.output_text, {
    answer: 'I analyzed your current workspace data. Please ask a more specific question about sales, inventory, menu, staff, or branches.',
    actions: [],
  });
}

export async function generateRestaurantInsights(params: {
  type: 'forecast' | 'menu_optimization' | 'discounts' | 'social_media';
  context: Record<string, unknown>;
}): Promise<Record<string, unknown>> {
  const ai = getClient();
  const prompts: Record<string, string> = {
    forecast:
      'Analyze restaurant sales, order items, and ingredient stock levels. Return JSON with keys: summary (string), dailyProjectedRevenue (number), monthlyProjectedRevenue (number), confidenceNote (string), topDemandDishes (array of {name, expectedQty, reason}), inventoryAlerts (array of {ingredient, daysLeft, suggestedReorderQty, urgency}).',
    menu_optimization:
      'Analyze menu item profitability, price, cost, and order volume. Return JSON with keys: summary (string), stars (array of {name, marginPct, recommendation}), underperformers (array of {name, issue, action}), comboIdeas (array of {title, items, suggestedPriceNote}).',
    discounts:
      'Generate personalized discount and retention offers based on customer segments, churn risk, and low-moving dishes. Return JSON with keys: summary (string), campaigns (array of {segment, title, discountText, channel, expectedLift, messageTemplate}).',
    social_media:
      'Create high-converting social media promotional posts for Instagram, WhatsApp Status, and X based on the featured dish/promotion context. Return JSON with keys: campaignTitle (string), instagramCaption (string), whatsappBroadcast (string), xPost (string), hashtags (array of string), bestPostingWindow (string).',
  };

  const interaction = await ai.interactions.create({
    model: GEMINI_MODEL,
    store: false,
    system_instruction: `${prompts[params.type]} Respond ONLY with valid JSON.`,
    input: JSON.stringify(params.context),
    generation_config: { thinking_level: 'low' },
    response_format: { type: 'text', mime_type: 'application/json' },
  });

  return parseJsonSafe<Record<string, unknown>>(interaction.output_text, {
    summary: 'Analysis completed.',
  });
}

export async function analyzeCustomerSentiment(params: {
  reviews: { id: string; customerName: string; rating: number; comment: string }[];
}): Promise<{
  overallScore: number;
  sentimentLabel: 'Positive' | 'Mixed' | 'Needs Attention';
  summary: string;
  topThemes: string[];
  recommendedActions: string[];
  items: { id: string; sentiment: 'positive' | 'neutral' | 'negative'; keyIssue: string }[];
}> {
  const ai = getClient();
  const interaction = await ai.interactions.create({
    model: GEMINI_MODEL,
    store: false,
    system_instruction:
      'You are a hospitality sentiment analyzer. Score overall guest satisfaction 0-100, classify each review as positive/neutral/negative, extract top themes, and suggest 3 concrete operational fixes.',
    input: JSON.stringify(params.reviews),
    generation_config: { thinking_level: 'low' },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          overallScore: { type: 'number' },
          sentimentLabel: { type: 'string' },
          summary: { type: 'string' },
          topThemes: { type: 'array', items: { type: 'string' } },
          recommendedActions: { type: 'array', items: { type: 'string' } },
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                sentiment: { type: 'string' },
                keyIssue: { type: 'string' },
              },
              required: ['id', 'sentiment', 'keyIssue'],
            },
          },
        },
        required: ['overallScore', 'sentimentLabel', 'summary', 'topThemes', 'recommendedActions', 'items'],
      },
    },
  });

  return parseJsonSafe(interaction.output_text, {
    overallScore: 0,
    sentimentLabel: 'Mixed' as const,
    summary: 'Unable to parse sentiment response.',
    topThemes: [],
    recommendedActions: [],
    items: [],
  });
}

// ---------- Decisions API (`gemini-decision-2`) ----------
export type DecisionQuestionSpec =
  | {
      key: string;
      type: 'noul';
      instructions: string;
      criteria?: { true_description?: string; false_description?: string };
    }
  | {
      key: string;
      type: 'choice';
      instructions: string;
      criteria: Record<string, string>;
    }
  | {
      key: string;
      type: 'score';
      instructions: string;
      criteria: string[];
    };

export async function evaluateRestaurantDecision(params: {
  preset: 'review_triage' | 'order_priority' | 'custom';
  inputText: string;
  customQuestions?: DecisionQuestionSpec[];
}): Promise<{
  preset: string;
  answers: Record<string, unknown>;
  totalOutputTokens: number;
}> {
  const decisionsAi = getDecisionsClient();

  let questions: Record<
    string,
    | { type: 'noul'; instructions: string; criteria?: { true_description?: string; false_description?: string } }
    | { type: 'choice'; instructions: string; criteria: Record<string, string> }
    | { type: 'score'; instructions: string; criteria: string[] }
  > = {};

  if (params.preset === 'review_triage') {
    questions = {
      needs_manager_escalation: {
        type: 'noul',
        instructions: 'Does this guest feedback or request require immediate restaurant manager escalation?',
        criteria: {
          true_description: 'Food safety issue, severe complaint, billing dispute, refund demand, or allergic incident.',
          false_description: 'General praise, minor preference note, or routine inquiry.',
        },
      },
      is_food_quality_issue: {
        type: 'noul',
        instructions: 'Is the customer reporting an issue with food preparation, freshness, or temperature?',
      },
      routing_department: {
        type: 'choice',
        instructions: 'Which restaurant department should handle this item first?',
        criteria: {
          kitchen_quality: 'Food taste, temperature, missing items, or allergen preparation issues.',
          delivery_dispatch: 'Late courier, damaged packaging in transit, or wrong drop-off address.',
          billing_refund: 'Overcharge, duplicate payment, promo code, or refund requests.',
          hospitality_followup: 'Waiter service feedback, seating, ambiance, or general thank-you.',
          other: 'Outside the listed departments.',
        },
      },
      urgency_severity: {
        type: 'score',
        instructions: 'Rate operational urgency from routine feedback to critical incident.',
        criteria: [
          'Routine positive or neutral feedback with no action needed.',
          'Minor inconvenience; standard apology or note suffices.',
          'Moderate service or delivery miss; proactive manager outreach advised.',
          'Critical incident (safety, illness, allergen, or payment dispute); immediate intervention required.',
        ],
      },
    };
  } else if (params.preset === 'order_priority') {
    questions = {
      allergy_or_dietary_critical: {
        type: 'noul',
        instructions: 'Does this order contain strict allergy, gluten-free, nut-free, halal, or dietary safety notes?',
      },
      is_time_sensitive_vip: {
        type: 'noul',
        instructions: 'Is this order marked urgent, VIP, scheduled pickup/delivery window, or large group catering?',
      },
      dispatch_lane: {
        type: 'choice',
        instructions: 'Which kitchen & dispatch lane should process this order?',
        criteria: {
          allergy_isolation: 'Separate prep surface and allergen verification required.',
          express_priority: 'Immediate expedite lane for urgent or delayed SLA.',
          scheduled_batch: 'Hold or synchronize preparation for scheduled pickup/delivery slot.',
          standard_line: 'Normal FIFO kitchen preparation sequence.',
        },
      },
      prep_complexity: {
        type: 'score',
        instructions: 'Rate preparation and packing complexity.',
        criteria: [
          'Simple single-item or cold beverage order.',
          'Standard multi-item meal with minimal modifiers.',
          'Complex multi-course or multi-modifier order requiring coordination.',
          'High-complexity large group, split allergies, or multi-station banquet order.',
        ],
      },
    };
  } else if (params.customQuestions && params.customQuestions.length > 0) {
    for (const q of params.customQuestions.slice(0, 12)) {
      const safeKey = q.key.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64) || 'question';
      if (q.type === 'noul') {
        questions[safeKey] = {
          type: 'noul',
          instructions: q.instructions,
          ...(q.criteria ? { criteria: q.criteria } : {}),
        };
      } else if (q.type === 'choice') {
        questions[safeKey] = {
          type: 'choice',
          instructions: q.instructions,
          criteria: q.criteria,
        };
      } else {
        questions[safeKey] = {
          type: 'score',
          instructions: q.instructions,
          criteria: q.criteria,
        };
      }
    }
  } else {
    throw new Error('At least one decision question is required.');
  }

  const result = await decisionsAi.decisions.create({
    model: DECISION_MODEL,
    input: params.inputText,
    questions,
  });

  if (!result.answers || Object.keys(result.answers).length === 0) {
    const reason = result.prompt_feedback ? JSON.stringify(result.prompt_feedback) : 'No decision answers returned.';
    throw new Error(`Decision model could not evaluate this input (${reason}).`);
  }

  return {
    preset: params.preset,
    answers: result.answers as Record<string, unknown>,
    totalOutputTokens: 0,
  };
}

// ---------- Search & Maps Grounding (`gemini-helium`) ----------
export async function runGroundedIntelligence(params: {
  mode: 'search' | 'maps';
  query: string;
  latitude?: number;
  longitude?: number;
  restaurantContext?: string;
}): Promise<{
  mode: 'search' | 'maps';
  answerText: string;
  sources: Array<{ url: string; title?: string }>;
  places: Array<{ name?: string; url: string; reviewSnippets?: unknown[] }>;
}> {
  const ai = getClient();

  if (params.mode === 'search') {
    const interaction = await ai.interactions.create({
      model: GEMINI_MODEL,
      input: params.restaurantContext
        ? `${params.query}\n\nContext: ${params.restaurantContext}`
        : params.query,
      system_instruction:
        'You are DineFlow Market & Culinary Intelligence Assistant. Use live Google Search results to give concise, accurate, up-to-date facts with clear headings or bullet points.',
      tools: [{ type: 'google_search' }],
      store: false,
    });

    const sourcesByUrl = new Map<string, { url: string; title?: string }>();
    for (const step of interaction.steps ?? []) {
      if (step.type === 'model_output') {
        for (const block of step.content ?? []) {
          if (block.type === 'text') {
            for (const ann of block.annotations ?? []) {
              if (ann.type === 'url_citation' && ann.url && !sourcesByUrl.has(ann.url)) {
                sourcesByUrl.set(ann.url, { url: ann.url, title: ann.title });
              }
            }
          }
        }
      }
    }

    return {
      mode: 'search',
      answerText: (interaction.output_text || '').trim(),
      sources: Array.from(sourcesByUrl.values()),
      places: [],
    };
  }

  // Maps grounding: DO NOT pass JSON response_format; return Markdown text + place citations
  const mapsTool: { type: 'google_maps'; latitude?: number; longitude?: number } = {
    type: 'google_maps',
  };
  if (typeof params.latitude === 'number' && Number.isFinite(params.latitude)) {
    mapsTool.latitude = params.latitude;
  }
  if (typeof params.longitude === 'number' && Number.isFinite(params.longitude)) {
    mapsTool.longitude = params.longitude;
  }

  const interaction = await ai.interactions.create({
    model: GEMINI_MODEL,
    input: params.restaurantContext
      ? `${params.query}\n\nReference business: ${params.restaurantContext}`
      : params.query,
    system_instruction:
      'You are DineFlow Local Location & Neighborhood Intelligence Assistant. Use Google Maps grounding to identify nearby venues, suppliers, landmarks, and delivery corridors in concise Markdown.',
    tools: [mapsTool],
    store: false,
  });

  const placesByUrl = new Map<
    string,
    { name?: string; url: string; reviewSnippets?: unknown[] }
  >();
  for (const step of interaction.steps ?? []) {
    if (step.type === 'google_maps_result') {
      for (const res of step.result ?? []) {
        for (const place of res.places ?? []) {
          if (place.url && !placesByUrl.has(place.url)) {
            placesByUrl.set(place.url, {
              name: place.name,
              url: place.url,
              reviewSnippets: place.review_snippets,
            });
          }
        }
      }
    } else if (step.type === 'model_output') {
      for (const block of step.content ?? []) {
        if (block.type === 'text') {
          for (const ann of block.annotations ?? []) {
            if (ann.type === 'place_citation' && ann.url && !placesByUrl.has(ann.url)) {
              placesByUrl.set(ann.url, {
                name: ann.name,
                url: ann.url,
                reviewSnippets: ann.review_snippets,
              });
            } else if (ann.type === 'url_citation' && ann.url && !placesByUrl.has(ann.url)) {
              placesByUrl.set(ann.url, {
                name: ann.title,
                url: ann.url,
              });
            }
          }
        }
      }
    }
  }

  return {
    mode: 'maps',
    answerText: (interaction.output_text || '').trim(),
    sources: [],
    places: Array.from(placesByUrl.values()),
  };
}

// ---------- Multi-Turn Gemini Chatbot (SSE + Session Isolation) ----------
interface ChatSessionState {
  ownerKey: string;
  interactionId: string;
  turns: Array<{ user: string; assistant: string }>;
  updatedAt: number;
}

const chatSessions = new Map<string, ChatSessionState>();

function pruneChatSessions() {
  if (chatSessions.size <= 300) return;
  const entries = Array.from(chatSessions.entries()).sort((a, b) => a[1].updatedAt - b[1].updatedAt);
  for (let i = 0; i < entries.length - 200; i += 1) {
    chatSessions.delete(entries[i][0]);
  }
}

export async function streamMultiTurnChat(params: {
  sessionId?: string;
  ownerKey: string;
  model: string;
  thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
  message: string;
  systemInstruction: string;
  onDelta: (text: string) => void;
}): Promise<{ sessionId: string; fullText: string; modelUsed: string }> {
  const ai = getClient();
  const model = FREE_CHAT_MODELS.has(params.model) ? params.model : GEMINI_MODEL;

  const existing =
    params.sessionId && chatSessions.get(params.sessionId)?.ownerKey === params.ownerKey
      ? chatSessions.get(params.sessionId)
      : undefined;

  const activeSessionId = existing
    ? params.sessionId!
    : `chat-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

  // Validate thinking_level compatibility per model
  let generationConfig: { thinking_level?: 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' } | undefined;
  if (params.thinkingLevel) {
    if (model === 'gemini-helium') {
      generationConfig = { thinking_level: params.thinkingLevel };
    } else if (model === 'gemini-4-hydrogen' && params.thinkingLevel !== 'minimal') {
      generationConfig = { thinking_level: params.thinkingLevel };
    } else if (model === 'gemini-3.5-flash-lite' && params.thinkingLevel === 'minimal') {
      generationConfig = { thinking_level: 'minimal' };
    }
  }

  const runStream = async (opts: { previousInteractionId?: string; statelessHistory?: Array<{ user: string; assistant: string }> }) => {
    let inputPayload:
      | string
      | Array<
          | { type: 'user_input'; content: Array<{ type: 'text'; text: string }> }
          | { type: 'model_output'; content: Array<{ type: 'text'; text: string }> }
        > = params.message;

    if (opts.statelessHistory && opts.statelessHistory.length > 0) {
      const steps: Array<
        | { type: 'user_input'; content: Array<{ type: 'text'; text: string }> }
        | { type: 'model_output'; content: Array<{ type: 'text'; text: string }> }
      > = [];
      for (const t of opts.statelessHistory.slice(-12)) {
        steps.push({ type: 'user_input', content: [{ type: 'text', text: t.user }] });
        steps.push({ type: 'model_output', content: [{ type: 'text', text: t.assistant }] });
      }
      steps.push({ type: 'user_input', content: [{ type: 'text', text: params.message }] });
      inputPayload = steps;
    }

    const stream = await ai.interactions.create({
      model,
      input: inputPayload,
      ...(opts.previousInteractionId ? { previous_interaction_id: opts.previousInteractionId } : {}),
      system_instruction: params.systemInstruction,
      ...(generationConfig ? { generation_config: generationConfig } : {}),
      stream: true,
    });

    let nextInteractionId = '';
    let fullText = '';
    for await (const event of stream) {
      if (event.event_type === 'interaction.created' || event.event_type === 'interaction.completed') {
        nextInteractionId = event.interaction.id || nextInteractionId;
      } else if (event.event_type === 'step.delta' && event.delta.type === 'text' && event.delta.text) {
        fullText += event.delta.text;
        params.onDelta(event.delta.text);
      }
    }
    return { nextInteractionId, fullText };
  };

  let result: { nextInteractionId: string; fullText: string };
  if (existing?.interactionId) {
    try {
      result = await runStream({ previousInteractionId: existing.interactionId });
    } catch {
      // Fallback gracefully to stateless replay if server-side interaction TTL expired
      result = await runStream({ statelessHistory: existing.turns });
    }
  } else {
    result = await runStream({});
  }

  const nextTurns = [...(existing?.turns ?? []), { user: params.message, assistant: result.fullText }].slice(-20);
  chatSessions.set(activeSessionId, {
    ownerKey: params.ownerKey,
    interactionId: result.nextInteractionId,
    turns: nextTurns,
    updatedAt: Date.now(),
  });
  pruneChatSessions();

  return {
    sessionId: activeSessionId,
    fullText: result.fullText,
    modelUsed: model,
  };
}

// ---------- General Pre-Recorded Audio File Transcription (`gemini-3.5-transcribe`) ----------
export async function transcribeGeneralAudio(params: {
  audioBase64: string;
  mimeType: string;
  languageHint?: string;
  includeActionSummary?: boolean;
}): Promise<{ transcript: string }> {
  const audioAi = getAudioClient();
  const normalizedMime = params.mimeType.split(';')[0].trim() || 'audio/webm';
  const promptText = params.includeActionSummary
    ? `Transcribe this audio accurately${params.languageHint ? ` (language hint: ${params.languageHint})` : ''}. After the verbatim transcript, append a brief bulleted summary of key requests or action items.`
    : `Transcribe this audio verbatim${params.languageHint ? ` (language hint: ${params.languageHint})` : ''}. Return only the accurate transcription.`;

  const interaction = await audioAi.interactions.create({
    model: TRANSCRIBE_MODEL,
    input: [
      {
        type: 'audio',
        data: params.audioBase64,
        mime_type: normalizedMime,
      },
      {
        type: 'text',
        text: promptText,
      },
    ],
    store: false,
  });

  const transcript = (interaction.output_text || '').trim();
  if (!transcript) {
    throw new Error('No speech could be transcribed from that audio file.');
  }
  return { transcript };
}
