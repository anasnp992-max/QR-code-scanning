import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Compass,
  Copy,
  FileAudio,
  Globe,
  Languages,
  MapPin,
  MessageSquarePlus,
  Mic,
  MicOff,
  Radio,
  Scale,
  Search,
  Send,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { Pcm24kPlayer, startMicPcm16kStream } from '../lib/liveAudio.ts';
import type { AdvancedState, OrderRecord, Restaurant } from '../types.ts';

interface SharedTabProps {
  restaurant: Restaurant;
  orders: OrderRecord[];
  advanced: AdvancedState;
  metricsSummary: string;
}

// ============================================================================
// 1. Multi-Turn Streaming Gemini Chatbot (`gemini-helium`, `gemini-4-hydrogen`, `gemini-3.5-flash-lite`)
// ============================================================================
export function MultiTurnChatTab({ restaurant, metricsSummary }: SharedTabProps) {
  const [model, setModel] = useState<'gemini-helium' | 'gemini-4-hydrogen' | 'gemini-3.5-flash-lite'>('gemini-helium');
  const [thinkingLevel, setThinkingLevel] = useState<'minimal' | 'low' | 'medium' | 'high' | 'xhigh'>('low');
  const [persona, setPersona] = useState(
    'You are DineFlow Restaurant AI Copilot. Give concise, practical, accurate hospitality and restaurant operations guidance.',
  );
  const [includeContext, setIncludeContext] = useState(true);
  const [sessionId, setSessionId] = useState<string | undefined>(undefined);
  const [messages, setMessages] = useState<Array<{ role: 'user' | 'assistant'; text: string }>>([
    {
      role: 'assistant',
      text: `Hello! I am your multi-turn Gemini copilot for ${restaurant.name}. Ask follow-up questions across menu engineering, delivery ops, staffing, or marketing — I preserve conversation memory across turns.`,
    },
  ]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const listEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streaming]);

  const startNewChat = () => {
    setSessionId(undefined);
    setErrorMsg('');
    setMessages([
      {
        role: 'assistant',
        text: `Started a fresh conversation for ${restaurant.name}. How can I help?`,
      },
    ]);
  };

  const sendMessage = async (override?: string) => {
    const text = (override ?? input).trim();
    if (!text || streaming) return;
    setInput('');
    setErrorMsg('');
    setStreaming(true);
    setMessages((prev) => [...prev, { role: 'user', text }, { role: 'assistant', text: '' }]);

    try {
      const effectiveThinking =
        model === 'gemini-3.5-flash-lite'
          ? 'minimal'
          : model === 'gemini-4-hydrogen' && thinkingLevel === 'minimal'
            ? 'low'
            : thinkingLevel;

      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId,
          model,
          thinkingLevel: effectiveThinking,
          message: text,
          persona,
          restaurantContext: includeContext ? metricsSummary : undefined,
        }),
      });

      if (!res.ok || !res.body) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || `Chat request failed (${res.status})`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split('\n\n');
        buffer = events.pop() || '';

        for (const block of events) {
          const lines = block.split('\n');
          const eventLine = lines.find((l) => l.startsWith('event:'));
          const dataLine = lines.find((l) => l.startsWith('data:'));
          if (!dataLine) continue;
          const evName = eventLine ? eventLine.slice(6).trim() : 'message';
          const payload = JSON.parse(dataLine.slice(5).trim()) as {
            text?: string;
            sessionId?: string;
            error?: string;
          };

          if (evName === 'delta' && payload.text) {
            setMessages((prev) => {
              const next = [...prev];
              const last = next[next.length - 1];
              if (last && last.role === 'assistant') {
                next[next.length - 1] = { ...last, text: last.text + payload.text };
              }
              return next;
            });
          } else if (evName === 'done' && payload.sessionId) {
            setSessionId(payload.sessionId);
          } else if (evName === 'error') {
            throw new Error(payload.error || 'Chat stream interrupted.');
          }
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reach Gemini chat.';
      setErrorMsg(msg);
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (last && last.role === 'assistant' && !last.text.trim()) {
          return prev.slice(0, -1);
        }
        return prev;
      });
    } finally {
      setStreaming(false);
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900">Multi-Turn Gemini Copilot</h2>
          <p className="text-xs text-slate-500">
            Stateful multi-turn streaming chat with selectable models, reasoning depth, and live branch metrics
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            value={model}
            onChange={(e) => setModel(e.target.value as typeof model)}
            className="px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white font-medium text-slate-800"
          >
            <option value="gemini-helium">Gemini Helium (Balanced)</option>
            <option value="gemini-4-hydrogen">Gemini 4 Hydrogen (Reasoning)</option>
            <option value="gemini-3.5-flash-lite">Gemini 3.5 Flash Lite (Fast)</option>
          </select>
          <select
            value={thinkingLevel}
            onChange={(e) => setThinkingLevel(e.target.value as typeof thinkingLevel)}
            disabled={model === 'gemini-3.5-flash-lite'}
            className="px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white text-slate-700 disabled:opacity-50"
          >
            {model === 'gemini-helium' && <option value="minimal">Thinking: Minimal</option>}
            <option value="low">Thinking: Low</option>
            <option value="medium">Thinking: Medium</option>
            <option value="high">Thinking: High</option>
            <option value="xhigh">Thinking: Extra High</option>
          </select>
          <button
            type="button"
            onClick={startNewChat}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50"
          >
            <MessageSquarePlus className="w-3.5 h-3.5" /> New Thread
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-xs">
        <div className="md:col-span-2 flex flex-wrap gap-1.5">
          {[
            {
              label: 'Operations Director',
              prompt:
                'You are DineFlow Operations Director. Focus on kitchen throughput, table turns, delivery SLAs, and food cost.',
            },
            {
              label: 'Executive Chef',
              prompt:
                'You are DineFlow Executive Chef. Help with prep lists, recipe standardization, allergen safety, and high-margin specials.',
            },
            {
              label: 'Growth & CRM Lead',
              prompt:
                'You are DineFlow Hospitality Marketing Strategist. Craft WhatsApp, loyalty, and takeaway/delivery retention campaigns.',
            },
          ].map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => setPersona(p.prompt)}
              className={`px-2.5 py-1 rounded-md border ${
                persona === p.prompt
                  ? 'border-orange-400 bg-orange-50 text-orange-800 font-semibold'
                  : 'border-slate-200 bg-slate-50 text-slate-600'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
        <label className="inline-flex items-center gap-2 justify-start md:justify-end text-slate-600 cursor-pointer">
          <input
            type="checkbox"
            checked={includeContext}
            onChange={(e) => setIncludeContext(e.target.checked)}
            className="rounded border-slate-300"
          />
          Include live menu &amp; sales context
        </label>
      </div>

      <div className="border border-slate-200 rounded-xl bg-slate-50/70 p-3 sm:p-4 h-[340px] overflow-y-auto space-y-3">
        {messages.map((m, i) => (
          <div
            key={i}
            className={`p-3 rounded-xl text-sm whitespace-pre-wrap leading-relaxed ${
              m.role === 'user'
                ? 'bg-slate-900 text-white ml-auto max-w-[85%] sm:max-w-xl'
                : 'bg-white border border-slate-200 text-slate-800 mr-auto max-w-[92%] sm:max-w-2xl'
            }`}
          >
            {m.text || (streaming && i === messages.length - 1 ? 'Thinking…' : '')}
          </div>
        ))}
        <div ref={listEndRef} />
      </div>

      {errorMsg && (
        <div className="text-xs bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg">
          {errorMsg}
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        {[
          'Build a 3-step weekend delivery & takeaway promo plan.',
          'How do we reduce kitchen ticket delays during dinner peak?',
          'Create a staff pre-shift briefing checklist for tonight.',
        ].map((q) => (
          <button
            key={q}
            type="button"
            disabled={streaming}
            onClick={() => void sendMessage(q)}
            className="text-xs px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 hover:border-orange-400 text-slate-700 disabled:opacity-50"
          >
            {q}
          </button>
        ))}
      </div>

      <div className="flex gap-2">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void sendMessage();
            }
          }}
          placeholder="Message your DineFlow Gemini copilot (supports follow-ups)..."
          className="flex-1 px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl"
        />
        <button
          type="button"
          disabled={streaming || !input.trim()}
          onClick={() => void sendMessage()}
          className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold bg-orange-600 text-white rounded-xl hover:bg-orange-700 disabled:opacity-45"
        >
          <Send className="w-3.5 h-3.5" /> {streaming ? 'Streaming...' : 'Send'}
        </button>
      </div>
    </div>
  );
}

// ============================================================================
// 2. Search & Maps Grounding (`gemini-helium` + `google_search` / `google_maps`)
// ============================================================================
export function SearchAndMapsTab({ restaurant }: SharedTabProps) {
  const [mode, setMode] = useState<'search' | 'maps'>('search');
  const [query, setQuery] = useState('');
  const [lat, setLat] = useState<string>('');
  const [lng, setLng] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [result, setResult] = useState<{
    mode: 'search' | 'maps';
    answerText: string;
    sources: Array<{ url: string; title?: string }>;
    places: Array<{ name?: string; url: string; reviewSnippets?: unknown[] }>;
  } | null>(null);

  const fillMyGps = () => {
    if (!navigator.geolocation) {
      setErrorMsg('Browser geolocation is unavailable.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLat(pos.coords.latitude.toFixed(5));
        setLng(pos.coords.longitude.toFixed(5));
      },
      () => setErrorMsg('Could not read GPS coordinates. You can enter coordinates or a city in the query.'),
      { timeout: 8000 },
    );
  };

  const runQuery = async (overrideQ?: string) => {
    const q = (overrideQ ?? query).trim();
    if (!q || busy) return;
    setQuery(q);
    setBusy(true);
    setErrorMsg('');
    try {
      const parsedLat = lat.trim() ? Number(lat) : undefined;
      const parsedLng = lng.trim() ? Number(lng) : undefined;
      const res = await fetch('/api/ai/grounded-query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode,
          query: q,
          ...(mode === 'maps' && Number.isFinite(parsedLat) ? { latitude: parsedLat } : {}),
          ...(mode === 'maps' && Number.isFinite(parsedLng) ? { longitude: parsedLng } : {}),
          restaurantContext: `${restaurant.name} (${restaurant.address || restaurant.city || 'Hospitality'})`,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Grounded search failed.');
      setResult(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to execute grounded query.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900">Google Search &amp; Maps Grounding</h2>
          <p className="text-xs text-slate-500">
            Real-time web culinary trends &amp; regulations (`google_search`) or local venue &amp; corridor mapping (`google_maps`)
          </p>
        </div>
        <div className="inline-flex bg-slate-100 p-1 rounded-lg text-xs">
          <button
            type="button"
            onClick={() => {
              setMode('search');
              setResult(null);
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-medium ${
              mode === 'search' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            <Globe className="w-3.5 h-3.5 text-blue-600" /> Google Search
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('maps');
              setResult(null);
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-medium ${
              mode === 'maps' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            <MapPin className="w-3.5 h-3.5 text-emerald-600" /> Google Maps
          </button>
        </div>
      </div>

      {mode === 'maps' && (
        <div className="flex flex-wrap items-center gap-2 text-xs bg-slate-50 border border-slate-200 rounded-lg p-3">
          <span className="font-medium text-slate-700">Location anchor (optional):</span>
          <input
            value={lat}
            onChange={(e) => setLat(e.target.value)}
            placeholder="Latitude (e.g. 25.2048)"
            className="w-36 px-2.5 py-1.5 border border-slate-200 rounded-md bg-white font-mono"
          />
          <input
            value={lng}
            onChange={(e) => setLng(e.target.value)}
            placeholder="Longitude (e.g. 55.2708)"
            className="w-36 px-2.5 py-1.5 border border-slate-200 rounded-md bg-white font-mono"
          />
          <button
            type="button"
            onClick={fillMyGps}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
          >
            <Compass className="w-3.5 h-3.5 text-emerald-600" /> Use My GPS
          </button>
        </div>
      )}

      <div className="flex flex-wrap gap-1.5 text-xs">
        {(mode === 'search'
          ? [
              'Top trending restaurant packaging and delivery food trends in 2026',
              'Current wholesale cardamom, saffron, and cooking oil price outlook',
              'Best practices for allergen labeling on takeaway and delivery menus',
            ]
          : [
              'Popular biryani and specialty dining competitors nearby with high ratings',
              'Major business parks, hotels, and landmarks good for lunch delivery nearby',
              'Wholesale restaurant produce and kitchen supply stores nearby',
            ]
        ).map((sample) => (
          <button
            key={sample}
            type="button"
            onClick={() => void runQuery(sample)}
            className="px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 hover:border-orange-400 text-slate-700 text-left"
          >
            {sample}
          </button>
        ))}
      </div>

      <div className="flex gap-2">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void runQuery();
          }}
          placeholder={
            mode === 'search'
              ? 'Ask a live web question (market pricing, culinary trends, regulations)...'
              : 'Ask about nearby restaurants, corporate hubs, landmarks, or suppliers...'
          }
          className="flex-1 px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl"
        />
        <button
          type="button"
          disabled={busy || !query.trim()}
          onClick={() => void runQuery()}
          className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold bg-slate-900 text-white rounded-xl hover:bg-slate-800 disabled:opacity-45"
        >
          <Search className="w-3.5 h-3.5" /> {busy ? 'Searching...' : 'Run Grounded Query'}
        </button>
      </div>

      {errorMsg && (
        <div className="text-xs bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg">
          {errorMsg}
        </div>
      )}

      {result && (
        <div className="space-y-4 pt-2 border-t border-slate-100">
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 text-sm text-slate-800 whitespace-pre-wrap leading-relaxed">
            {result.answerText || 'No response text returned.'}
          </div>

          {result.sources.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-bold text-slate-800">Verified Web Sources ({result.sources.length})</p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {result.sources.map((s) => (
                  <a
                    key={s.url}
                    href={s.url}
                    target="_blank"
                    rel="noreferrer"
                    className="block p-3 border border-slate-200 rounded-lg hover:border-blue-400 bg-white text-xs transition-colors"
                  >
                    <p className="font-semibold text-blue-700 truncate">{s.title || s.url}</p>
                    <p className="text-[11px] text-slate-500 truncate mt-0.5">{s.url}</p>
                  </a>
                ))}
              </div>
            </div>
          )}

          {result.places.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-bold text-slate-800">Google Maps Places ({result.places.length})</p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {result.places.map((p) => (
                  <a
                    key={p.url}
                    href={p.url}
                    target="_blank"
                    rel="noreferrer"
                    className="block p-3 border border-emerald-200 rounded-lg hover:border-emerald-500 bg-emerald-50/40 text-xs transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 truncate">{p.name || 'View Place on Maps'}</span>
                      <span className="text-[11px] font-medium text-emerald-700 shrink-0">Open Maps →</span>
                    </div>
                    {Array.isArray(p.reviewSnippets) && p.reviewSnippets.length > 0 && (
                      <p className="text-[11px] text-slate-600 mt-1 line-clamp-2">
                        {String((p.reviewSnippets[0] as { text?: string })?.text || p.reviewSnippets[0])}
                      </p>
                    )}
                  </a>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ============================================================================
// 3. Decisions API (`gemini-decision-2` — `noul`, `choice`, `score`)
// ============================================================================
type DecisionAnswer =
  | { type: 'noul'; noul: number; confidence: number }
  | { type: 'choice'; choice: string; probabilities: Record<string, number>; confidence: number }
  | {
      type: 'score';
      score: number;
      legend: Record<string, string>;
      probabilities: Record<string, number>;
      confidence: number;
    };

export function DecisionScorerTab({ advanced, orders }: SharedTabProps) {
  const [preset, setPreset] = useState<'review_triage' | 'order_priority' | 'custom'>('review_triage');
  const [inputText, setInputText] = useState(
    'Order #DF-2041 arrived 35 minutes late with cold chicken biriyani and leaked raita packaging. Customer is requesting a full refund.',
  );
  const [customInstruction, setCustomInstruction] = useState(
    'Does this menu item description highlight authentic regional spice preparation?',
  );
  const [customChoices, setCustomChoices] = useState('premium_signature, family_value, quick_snack, beverage_addon');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [decisionResult, setDecisionResult] = useState<{
    answers: Record<string, DecisionAnswer>;
    totalOutputTokens: number;
  } | null>(null);

  const runDecision = async () => {
    if (!inputText.trim() || busy) return;
    setBusy(true);
    setErrorMsg('');
    try {
      const customQuestions =
        preset === 'custom'
          ? [
              {
                key: 'yes_no_check',
                type: 'noul' as const,
                instructions: customInstruction.trim() || 'Is this input positive and actionable?',
              },
              {
                key: 'category_sort',
                type: 'choice' as const,
                instructions: 'Select the best matching category for this input.',
                criteria: Object.fromEntries(
                  customChoices
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean)
                    .slice(0, 8)
                    .map((k) => [k.replace(/[^A-Za-z0-9_-]/g, '_'), `Fits category ${k}`]),
                ),
              },
              {
                key: 'quality_rubric',
                type: 'score' as const,
                instructions: 'Score overall quality or urgency from lowest (0) to highest (3).',
                criteria: ['Low / Minimal', 'Moderate', 'High', 'Critical / Top Priority'],
              },
            ]
          : undefined;

      const res = await fetch('/api/ai/decision', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          preset,
          inputText: inputText.trim(),
          customQuestions,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Decision evaluation failed.');
      setDecisionResult(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to evaluate with gemini-decision-2.');
    } finally {
      setBusy(false);
    }
  };

  const sampleReview = advanced.reviews[0];
  const sampleOrder = orders[0];

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Scale className="w-4 h-4 text-orange-600" /> Calibrated Decision, Sort &amp; Score (`gemini-decision-2`)
          </h2>
          <p className="text-xs text-slate-500">
            Zero-output-token calibrated probabilities (`noul` yes/no, `choice` routing, and `score` rubric grading)
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5 text-xs">
          {[
            { id: 'review_triage', label: 'Review & Refund Triage' },
            { id: 'order_priority', label: 'Order Priority & Allergy Risk' },
            { id: 'custom', label: 'Custom Gate & Rubric' },
          ].map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => {
                setPreset(p.id as typeof preset);
                setDecisionResult(null);
              }}
              className={`px-3 py-1.5 rounded-lg border font-medium ${
                preset === p.id
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-slate-50 text-slate-700 border-slate-200'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap gap-2 text-xs">
        {sampleReview && (
          <button
            type="button"
            onClick={() => {
              setPreset('review_triage');
              setInputText(`Guest ${sampleReview.customerName} (${sampleReview.rating}/5): ${sampleReview.comment}`);
            }}
            className="px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 text-slate-700 hover:border-orange-400"
          >
            Load Latest Review ({sampleReview.customerName})
          </button>
        )}
        {sampleOrder && (
          <button
            type="button"
            onClick={() => {
              setPreset('order_priority');
              setInputText(
                `Order ${sampleOrder.orderNumber} (${sampleOrder.orderType || 'dine_in'}): ${sampleOrder.items
                  .map((i) => `${i.quantity}x ${i.name}${i.note ? ` (${i.note})` : ''}`)
                  .join(', ')}. Notes: ${sampleOrder.cookingNotes || 'None'}`,
              );
            }}
            className="px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 text-slate-700 hover:border-orange-400"
          >
            Load Order {sampleOrder.orderNumber}
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            setPreset('order_priority');
            setInputText(
              'URGENT VIP Delivery for Table/Corporate Hub: 4x Paneer Tikka (STRICT NUT ALLERGY — severe peanut anaphylaxis, clean grill required), 2x Garlic Naan. Must leave kitchen within 15 mins.',
            );
          }}
          className="px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 text-slate-700 hover:border-orange-400"
        >
          Load Allergy Critical Sample
        </button>
      </div>

      {preset === 'custom' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs bg-slate-50 border border-slate-200 rounded-lg p-3">
          <div>
            <label className="font-semibold text-slate-700 block mb-1">Yes/No Check Instructions</label>
            <input
              value={customInstruction}
              onChange={(e) => setCustomInstruction(e.target.value)}
              className="w-full px-2.5 py-1.5 border border-slate-200 rounded-md bg-white"
            />
          </div>
          <div>
            <label className="font-semibold text-slate-700 block mb-1">Sort Categories (comma-separated)</label>
            <input
              value={customChoices}
              onChange={(e) => setCustomChoices(e.target.value)}
              className="w-full px-2.5 py-1.5 border border-slate-200 rounded-md bg-white"
            />
          </div>
        </div>
      )}

      <div className="space-y-2">
        <textarea
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          rows={3}
          placeholder="Paste guest feedback, refund message, kitchen order notes, or custom text to evaluate..."
          className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl"
        />
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-slate-500">
            Powered by `ai.decisions.create` (`gemini-decision-2`, calibrated probability output)
          </span>
          <button
            type="button"
            disabled={busy || !inputText.trim()}
            onClick={() => void runDecision()}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-orange-600 text-white rounded-lg hover:bg-orange-700 disabled:opacity-45"
          >
            <Sparkles className="w-3.5 h-3.5" /> {busy ? 'Evaluating...' : 'Evaluate Decision'}
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="text-xs bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg">
          {errorMsg}
        </div>
      )}

      {decisionResult && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-slate-100 text-xs">
          {Object.entries(decisionResult.answers).map(([qKey, ans]) => (
            <div key={qKey} className="border border-slate-200 rounded-xl p-3.5 bg-slate-50/70 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono font-bold text-slate-900">{qKey}</span>
                <span className="px-2 py-0.5 rounded bg-white border border-slate-200 font-mono text-[10px] uppercase text-slate-600">
                  {ans.type}
                </span>
              </div>

              {ans.type === 'noul' && (
                <div className="space-y-1.5">
                  <div className="flex justify-between font-mono">
                    <span className={ans.noul >= 0.5 ? 'text-orange-700 font-bold' : 'text-emerald-700 font-bold'}>
                      {ans.noul >= 0.5 ? 'YES' : 'NO'} · P(true)={(ans.noul * 100).toFixed(1)}%
                    </span>
                    <span className="text-slate-500">Confidence {(ans.confidence * 100).toFixed(1)}%</span>
                  </div>
                  <div className="h-2 bg-slate-200 rounded-full overflow-hidden">
                    <div
                      className={`h-full ${ans.noul >= 0.5 ? 'bg-orange-600' : 'bg-emerald-600'}`}
                      style={{ width: `${Math.round(ans.noul * 100)}%` }}
                    />
                  </div>
                </div>
              )}

              {ans.type === 'choice' && (
                <div className="space-y-1.5">
                  <div className="flex justify-between">
                    <span className="font-semibold text-slate-900">Selected: {ans.choice}</span>
                    <span className="font-mono text-slate-500">Conf {(ans.confidence * 100).toFixed(1)}%</span>
                  </div>
                  <div className="space-y-1">
                    {Object.entries(ans.probabilities || {})
                      .sort(([, a], [, b]) => b - a)
                      .map(([opt, prob]) => (
                        <div key={opt} className="flex items-center gap-2">
                          <span className="w-32 truncate text-slate-700">{opt}</span>
                          <div className="flex-1 h-1.5 bg-slate-200 rounded-full overflow-hidden">
                            <div className="h-full bg-slate-900" style={{ width: `${Math.round(prob * 100)}%` }} />
                          </div>
                          <span className="w-11 text-right font-mono text-slate-600">{(prob * 100).toFixed(0)}%</span>
                        </div>
                      ))}
                  </div>
                </div>
              )}

              {ans.type === 'score' && (
                <div className="space-y-1.5">
                  <div className="flex justify-between font-mono">
                    <span className="font-bold text-orange-700">
                      Expected Score: {ans.score.toFixed(2)} / {Math.max(1, Object.keys(ans.legend || {}).length - 1)}
                    </span>
                    <span className="text-slate-500">Cluster {(ans.confidence * 100).toFixed(0)}%</span>
                  </div>
                  <div className="space-y-1">
                    {Object.entries(ans.probabilities || {}).map(([idx, prob]) => (
                      <div key={idx} className="flex items-center gap-2">
                        <span className="flex-1 truncate text-slate-700" title={ans.legend?.[idx]}>
                          [{idx}] {ans.legend?.[idx] || idx}
                        </span>
                        <span className="font-mono text-slate-600">{(prob * 100).toFixed(0)}%</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ============================================================================
// 4. Live Voice & Live Translation (`gemini-4-live` & `gemini-4-live-translate`)
// ============================================================================
const TRANSLATE_LANGS = [
  { code: 'es', label: 'Spanish (Español)' },
  { code: 'ar', label: 'Arabic (العربية)' },
  { code: 'hi', label: 'Hindi (हिन्दी)' },
  { code: 'ml', label: 'Malayalam (മലയാളം)' },
  { code: 'ta', label: 'Tamil (தமிழ்)' },
  { code: 'fr', label: 'French (Français)' },
  { code: 'de', label: 'German (Deutsch)' },
  { code: 'ja', label: 'Japanese (日本語)' },
  { code: 'ko', label: 'Korean (한국어)' },
  { code: 'zh', label: 'Chinese (中文)' },
  { code: 'it', label: 'Italian (Italiano)' },
  { code: 'pt', label: 'Portuguese (Português)' },
];

export function LiveVoiceTranslateTab({ restaurant }: SharedTabProps) {
  const [liveMode, setLiveMode] = useState<'voice' | 'translate'>('voice');
  const [voiceName, setVoiceName] = useState('Zephyr');
  const [thinking, setThinking] = useState<'minimal' | 'low' | 'medium' | 'high'>('minimal');
  const [targetLang, setTargetLang] = useState('es');
  const [translateVoice, setTranslateVoice] = useState('');
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [textFollowup, setTextFollowup] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [logs, setLogs] = useState<Array<{ id: number; speaker: 'You' | 'Gemini'; text: string }>>([]);

  const wsRef = useRef<WebSocket | null>(null);
  const micStopRef = useRef<(() => void) | null>(null);
  const playerRef = useRef<Pcm24kPlayer | null>(null);
  const seqRef = useRef(1);

  const appendLog = (speaker: 'You' | 'Gemini', text: string) => {
    const clean = text.trim();
    if (!clean) return;
    setLogs((prev) => {
      const last = prev[prev.length - 1];
      if (last && last.speaker === speaker) {
        return [...prev.slice(0, -1), { ...last, text: `${last.text} ${clean}`.trim() }];
      }
      return [...prev, { id: seqRef.current++, speaker, text: clean }].slice(-40);
    });
  };

  const stopSession = () => {
    micStopRef.current?.();
    micStopRef.current = null;
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {}
      wsRef.current = null;
    }
    playerRef.current?.dispose();
    playerRef.current = null;
    setConnected(false);
    setConnecting(false);
    setMicLevel(0);
  };

  useEffect(() => {
    return () => {
      stopSession();
    };
  }, []);

  const startSession = async () => {
    if (connected || connecting) {
      stopSession();
      return;
    }
    setErrorMsg('');
    setConnecting(true);

    try {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const qs =
        liveMode === 'voice'
          ? `voice=${encodeURIComponent(voiceName)}&thinking=${encodeURIComponent(thinking)}&restaurantName=${encodeURIComponent(restaurant.name)}`
          : `targetLang=${encodeURIComponent(targetLang)}&voice=${encodeURIComponent(translateVoice)}`;
      const path = liveMode === 'voice' ? '/ws/live-voice' : '/ws/live-translate';

      const ws = new WebSocket(`${proto}//${window.location.host}${path}?${qs}`);
      wsRef.current = ws;
      const player = new Pcm24kPlayer();
      playerRef.current = player;

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data) as {
            ready?: boolean;
            audio?: string;
            inputTranscript?: string;
            outputTranscript?: string;
            interrupted?: boolean;
            error?: string;
          };
          if (msg.error) {
            setErrorMsg(msg.error);
          }
          if (msg.ready) {
            setConnected(true);
            setConnecting(false);
          }
          if (msg.interrupted) {
            player.clearQueue();
          }
          if (msg.audio) {
            player.enqueueBase64(msg.audio);
          }
          if (msg.inputTranscript) {
            appendLog('You', msg.inputTranscript);
          }
          if (msg.outputTranscript) {
            appendLog('Gemini', msg.outputTranscript);
          }
        } catch {}
      };

      ws.onerror = () => {
        setErrorMsg('Live WebSocket connection error.');
        stopSession();
      };

      ws.onclose = () => {
        stopSession();
      };

      const mic = await startMicPcm16kStream({
        onChunkBase64: (base64Pcm16k, rmsLevel) => {
          setMicLevel(rmsLevel);
          if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify({ audio: base64Pcm16k }));
          }
        },
      });
      micStopRef.current = mic.stop;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to start microphone or Live session.');
      stopSession();
    }
  };

  const sendText = () => {
    const clean = textFollowup.trim();
    if (!clean || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN || liveMode !== 'voice') return;
    wsRef.current.send(JSON.stringify({ text: clean }));
    appendLog('You', clean);
    setTextFollowup('');
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Radio className="w-4 h-4 text-orange-600" /> Real-Time Live Voice &amp; Speech Translation
          </h2>
          <p className="text-xs text-slate-500">
            Bidirectional 16kHz mic streaming &amp; gapless 24kHz Gemini audio responses (`gemini-4-live` / `gemini-4-live-translate`)
          </p>
        </div>

        <div className="inline-flex bg-slate-100 p-1 rounded-lg text-xs">
          <button
            type="button"
            onClick={() => {
              stopSession();
              setLiveMode('voice');
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-medium ${
              liveMode === 'voice' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            <Mic className="w-3.5 h-3.5 text-orange-600" /> Live Conversation
          </button>
          <button
            type="button"
            onClick={() => {
              stopSession();
              setLiveMode('translate');
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-medium ${
              liveMode === 'translate' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            <Languages className="w-3.5 h-3.5 text-blue-600" /> Live Interpreter
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs bg-slate-50 border border-slate-200 rounded-xl p-3">
        {liveMode === 'voice' ? (
          <>
            <div>
              <label className="font-semibold text-slate-700 block mb-1">Preset Voice</label>
              <select
                disabled={connected || connecting}
                value={voiceName}
                onChange={(e) => setVoiceName(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white"
              >
                {['Zephyr', 'Kore', 'Puck', 'Charon', 'Fenrir'].map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="font-semibold text-slate-700 block mb-1">Live Thinking Depth</label>
              <select
                disabled={connected || connecting}
                value={thinking}
                onChange={(e) => setThinking(e.target.value as typeof thinking)}
                className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white"
              >
                <option value="minimal">Minimal (Fastest)</option>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </select>
            </div>
            <div className="flex items-end">
              <button
                type="button"
                onClick={() => void startSession()}
                className={`w-full inline-flex items-center justify-center gap-2 py-2 px-4 rounded-lg font-semibold text-white transition-colors ${
                  connected || connecting ? 'bg-red-600 hover:bg-red-700' : 'bg-orange-600 hover:bg-orange-700'
                }`}
              >
                {connected || connecting ? (
                  <>
                    <MicOff className="w-4 h-4" /> {connecting ? 'Connecting...' : 'End Live Call'}
                  </>
                ) : (
                  <>
                    <Mic className="w-4 h-4" /> Start Live Voice
                  </>
                )}
              </button>
            </div>
          </>
        ) : (
          <>
            <div>
              <label className="font-semibold text-slate-700 block mb-1">Translate Speech Into</label>
              <select
                disabled={connected || connecting}
                value={targetLang}
                onChange={(e) => setTargetLang(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white"
              >
                {TRANSLATE_LANGS.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="font-semibold text-slate-700 block mb-1">Interpreter Voice</label>
              <select
                disabled={connected || connecting}
                value={translateVoice}
                onChange={(e) => setTranslateVoice(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white"
              >
                <option value="">Mirror Speaker Voice (Auto)</option>
                <option value="Kore">Kore (Preset)</option>
                <option value="Zephyr">Zephyr (Preset)</option>
                <option value="Puck">Puck (Preset)</option>
              </select>
            </div>
            <div className="flex items-end">
              <button
                type="button"
                onClick={() => void startSession()}
                className={`w-full inline-flex items-center justify-center gap-2 py-2 px-4 rounded-lg font-semibold text-white transition-colors ${
                  connected || connecting ? 'bg-red-600 hover:bg-red-700' : 'bg-blue-600 hover:bg-blue-700'
                }`}
              >
                {connected || connecting ? (
                  <>
                    <MicOff className="w-4 h-4" /> {connecting ? 'Connecting...' : 'Stop Interpreter'}
                  </>
                ) : (
                  <>
                    <Languages className="w-4 h-4" /> Start Live Translate
                  </>
                )}
              </button>
            </div>
          </>
        )}
      </div>

      {/* Live level bar */}
      <div className="flex items-center gap-3 text-xs text-slate-600">
        <span
          className={`inline-block w-2.5 h-2.5 rounded-full ${
            connected ? 'bg-emerald-500 animate-pulse' : connecting ? 'bg-amber-500 animate-pulse' : 'bg-slate-300'
          }`}
        />
        <span>{connected ? 'Live mic active (16kHz PCM -> 24kHz audio playback)' : connecting ? 'Opening Live session...' : 'Idle — tap Start to connect microphone'}</span>
        <div className="flex-1 h-2 bg-slate-100 rounded-full overflow-hidden max-w-xs">
          <div
            className="h-full bg-emerald-500 transition-all duration-75"
            style={{ width: `${Math.round(micLevel * 100)}%` }}
          />
        </div>
        {logs.length > 0 && (
          <button
            type="button"
            onClick={() => setLogs([])}
            className="ml-auto inline-flex items-center gap-1 text-slate-500 hover:text-slate-800"
          >
            <Trash2 className="w-3.5 h-3.5" /> Clear
          </button>
        )}
      </div>

      {errorMsg && (
        <div className="text-xs bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg">
          {errorMsg}
        </div>
      )}

      <div className="border border-slate-200 rounded-xl bg-slate-50/70 p-3 sm:p-4 h-56 overflow-y-auto space-y-2 text-xs">
        {logs.length === 0 ? (
          <p className="text-slate-500 text-center py-12">
            {liveMode === 'voice'
              ? 'Speak naturally once connected — interrupt anytime and Gemini pauses immediately.'
              : 'Speak to hear real-time translated speech and dual-language live captions.'}
          </p>
        ) : (
          logs.map((entry) => (
            <div
              key={entry.id}
              className={`p-2.5 rounded-lg max-w-xl ${
                entry.speaker === 'You'
                  ? 'bg-slate-900 text-white ml-auto'
                  : 'bg-white border border-slate-200 text-slate-800'
              }`}
            >
              <span className="font-semibold block text-[10px] opacity-70 mb-0.5">{entry.speaker}</span>
              {entry.text}
            </div>
          ))
        )}
      </div>

      {liveMode === 'voice' && (
        <div className="flex gap-2">
          <input
            disabled={!connected}
            value={textFollowup}
            onChange={(e) => setTextFollowup(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') sendText();
            }}
            placeholder={connected ? 'Or type a quick message into the live voice session...' : 'Start live voice first to send text turns'}
            className="flex-1 px-3 py-2 text-xs border border-slate-200 rounded-lg disabled:bg-slate-50"
          />
          <button
            type="button"
            disabled={!connected || !textFollowup.trim()}
            onClick={sendText}
            className="px-3.5 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg disabled:opacity-45"
          >
            Send Turn
          </button>
        </div>
      )}
    </div>
  );
}

// ============================================================================
// 5. Audio Transcription (`gemini-3.5-transcribe-live` + `gemini-3.5-transcribe`)
// ============================================================================
function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const str = typeof reader.result === 'string' ? reader.result : '';
      const idx = str.indexOf(',');
      resolve(idx >= 0 ? str.slice(idx + 1) : str);
    };
    reader.onerror = () => reject(new Error('Failed to read audio file.'));
    reader.readAsDataURL(file);
  });
}

export function TranscribeStudioTab() {
  const [subMode, setSubMode] = useState<'live' | 'file'>('live');
  const [langCode, setLangCode] = useState('');
  const [liveActive, setLiveActive] = useState(false);
  const [interimText, setInterimText] = useState('');
  const [finalLines, setFinalLines] = useState<string[]>([]);
  const [micLevel, setMicLevel] = useState(0);

  // File upload state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [includeActionSummary, setIncludeActionSummary] = useState(true);
  const [fileBusy, setFileBusy] = useState(false);
  const [fileTranscript, setFileTranscript] = useState('');
  const [copied, setCopied] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const wsRef = useRef<WebSocket | null>(null);
  const micStopRef = useRef<(() => void) | null>(null);

  const stopLiveTranscribe = () => {
    micStopRef.current?.();
    micStopRef.current = null;
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {}
      wsRef.current = null;
    }
    setLiveActive(false);
    setMicLevel(0);
    setInterimText('');
  };

  useEffect(() => {
    return () => stopLiveTranscribe();
  }, []);

  const toggleLiveTranscribe = async () => {
    if (liveActive) {
      stopLiveTranscribe();
      return;
    }
    setErrorMsg('');
    try {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const qs = langCode ? `?lang=${encodeURIComponent(langCode)}` : '';
      const ws = new WebSocket(`${proto}//${window.location.host}/ws/live-transcribe${qs}`);
      wsRef.current = ws;

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data) as {
            ready?: boolean;
            interimTranscript?: string;
            transcript?: string;
            error?: string;
          };
          if (msg.error) setErrorMsg(msg.error);
          if (msg.ready) setLiveActive(true);
          if (typeof msg.interimTranscript === 'string') {
            setInterimText(msg.interimTranscript);
          }
          if (msg.transcript) {
            setInterimText('');
            setFinalLines((prev) => [...prev, msg.transcript!.trim()].filter(Boolean));
          }
        } catch {}
      };
      ws.onerror = () => {
        setErrorMsg('Live transcription WebSocket error.');
        stopLiveTranscribe();
      };
      ws.onclose = () => stopLiveTranscribe();

      const mic = await startMicPcm16kStream({
        onChunkBase64: (base64Pcm16k, rms) => {
          setMicLevel(rms);
          if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify({ audio: base64Pcm16k }));
          }
        },
      });
      micStopRef.current = mic.stop;
      setLiveActive(true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to start live transcription.');
      stopLiveTranscribe();
    }
  };

  const transcribeSelectedFile = async () => {
    if (!selectedFile || fileBusy) return;
    setErrorMsg('');
    if (selectedFile.size > 4.6 * 1024 * 1024) {
      setErrorMsg('Please select an audio file under 4.6 MB.');
      return;
    }
    setFileBusy(true);
    try {
      const audioBase64 = await fileToBase64(selectedFile);
      const res = await fetch('/api/ai/transcribe-file', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audioBase64,
          mimeType: selectedFile.type || 'audio/mpeg',
          languageHint: langCode || undefined,
          includeActionSummary,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Audio file transcription failed.');
      setFileTranscript(data.transcript || '');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to transcribe audio file.');
    } finally {
      setFileBusy(false);
    }
  };

  const combinedLiveText = [...finalLines, interimText].filter(Boolean).join(' ');
  const activeCopyTarget = subMode === 'live' ? combinedLiveText : fileTranscript;

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <FileAudio className="w-4 h-4 text-orange-600" /> Gemini Audio Transcription Studio
          </h2>
          <p className="text-xs text-slate-500">
            Real-time streaming dictation (`gemini-3.5-transcribe-live`) &amp; uploaded audio file transcription (`gemini-3.5-transcribe`)
          </p>
        </div>

        <div className="inline-flex bg-slate-100 p-1 rounded-lg text-xs">
          <button
            type="button"
            onClick={() => setSubMode('live')}
            className={`px-3 py-1.5 rounded-md font-medium ${
              subMode === 'live' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Live Mic Stream
          </button>
          <button
            type="button"
            onClick={() => {
              stopLiveTranscribe();
              setSubMode('file');
            }}
            className={`px-3 py-1.5 rounded-md font-medium ${
              subMode === 'file' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Audio File Upload
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 text-xs bg-slate-50 border border-slate-200 rounded-xl p-3">
        <label className="font-semibold text-slate-700">Language:</label>
        <select
          disabled={liveActive}
          value={langCode}
          onChange={(e) => setLangCode(e.target.value)}
          className="px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white"
        >
          <option value="">Auto-detect Language</option>
          <option value="en">English</option>
          <option value="ml">Malayalam</option>
          <option value="hi">Hindi</option>
          <option value="ar">Arabic</option>
          <option value="es">Spanish</option>
          <option value="fr">French</option>
          <option value="ta">Tamil</option>
        </select>

        {subMode === 'live' ? (
          <>
            <button
              type="button"
              onClick={() => void toggleLiveTranscribe()}
              className={`inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg font-semibold text-white ${
                liveActive ? 'bg-red-600 hover:bg-red-700' : 'bg-orange-600 hover:bg-orange-700'
              }`}
            >
              {liveActive ? (
                <>
                  <MicOff className="w-3.5 h-3.5" /> Stop Dictation
                </>
              ) : (
                <>
                  <Mic className="w-3.5 h-3.5" /> Start Live Transcribe
                </>
              )}
            </button>
            <div className="flex-1 h-2 bg-slate-200 rounded-full overflow-hidden max-w-[160px]">
              <div className="h-full bg-orange-500 transition-all duration-75" style={{ width: `${Math.round(micLevel * 100)}%` }} />
            </div>
            {finalLines.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setFinalLines([]);
                  setInterimText('');
                }}
                className="text-slate-500 hover:text-slate-800"
              >
                Clear
              </button>
            )}
          </>
        ) : (
          <label className="inline-flex items-center gap-2 text-slate-700 cursor-pointer ml-auto">
            <input
              type="checkbox"
              checked={includeActionSummary}
              onChange={(e) => setIncludeActionSummary(e.target.checked)}
              className="rounded border-slate-300"
            />
            Include key request &amp; action-item bullets
          </label>
        )}
      </div>

      {errorMsg && (
        <div className="text-xs bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg">
          {errorMsg}
        </div>
      )}

      {subMode === 'live' ? (
        <div className="border border-slate-200 rounded-xl bg-slate-50/70 p-4 min-h-[200px] space-y-2 text-sm text-slate-800">
          {finalLines.length === 0 && !interimText ? (
            <p className="text-xs text-slate-500">
              Start live transcription to dictate shift notes, kitchen prep instructions, supplier call memos, or guest orders in real time.
            </p>
          ) : (
            <p className="whitespace-pre-wrap leading-relaxed">
              {finalLines.join(' ')}
              {interimText ? <span className="text-slate-400 italic"> {interimText}</span> : null}
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center gap-3 border border-dashed border-slate-300 rounded-xl p-4 bg-slate-50/70">
            <label className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold bg-white border border-slate-200 rounded-lg cursor-pointer hover:bg-slate-50 shrink-0">
              <Upload className="w-3.5 h-3.5 text-orange-600" />
              Choose Audio (.mp3, .wav, .webm, .m4a)
              <input
                type="file"
                accept="audio/*"
                className="hidden"
                onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
              />
            </label>
            <span className="text-xs text-slate-600 truncate flex-1">
              {selectedFile ? `${selectedFile.name} (${(selectedFile.size / 1024).toFixed(0)} KB)` : 'No audio file selected'}
            </span>
            <button
              type="button"
              disabled={!selectedFile || fileBusy}
              onClick={() => void transcribeSelectedFile()}
              className="px-4 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-45 shrink-0"
            >
              {fileBusy ? 'Transcribing...' : 'Transcribe File'}
            </button>
          </div>

          {fileTranscript && (
            <div className="border border-slate-200 rounded-xl bg-slate-50/70 p-4 text-sm text-slate-800 whitespace-pre-wrap leading-relaxed">
              {fileTranscript}
            </div>
          )}
        </div>
      )}

      {activeCopyTarget && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(activeCopyTarget);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1800);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-200 rounded-lg bg-white text-slate-700 hover:bg-slate-50"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? 'Copied Transcript' : 'Copy Transcript'}
          </button>
        </div>
      )}
    </div>
  );
}
