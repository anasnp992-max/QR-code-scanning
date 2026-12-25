import { GoogleGenAI } from '@google/genai';

const GEMINI_MODEL = 'gemini-helium';
const TRANSCRIBE_MODEL = 'gemini-3.5-transcribe';
const TTS_MODEL = 'gemini-3.8-flash-lite-tts';

let cachedAi: GoogleGenAI | null = null;
let cachedAudioAi: GoogleGenAI | null = null;

function getClient(): GoogleGenAI {
  if (cachedAi) return cachedAi;
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in Settings > Secrets.');
  }
  cachedAi = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
  return cachedAi;
}

function getAudioClient(): GoogleGenAI {
  if (cachedAudioAi) return cachedAudioAi;
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in Settings > Secrets.');
  }
  // Audio transcription & TTS require v1beta on @google/genai.
  cachedAudioAi = new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
  return cachedAudioAi;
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
