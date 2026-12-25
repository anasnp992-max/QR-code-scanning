import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  MessageSquare,
  Mic,
  MicOff,
  Minus,
  Monitor,
  Plus,
  RotateCcw,
  Send,
  Sparkles,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { GroupCartEntry, MenuProduct, OrderRecord, Restaurant, RestaurantTable } from '../types.ts';
import { formatMoney } from '../lib/format.ts';
import { matchCustomerMenuQuery } from '../lib/restaurantIntelligence.ts';
import { GroupOrderPanel } from './GroupOrderPanel.tsx';

interface CustomerAiPanelProps {
  restaurant: Restaurant;
  table: RestaurantTable;
  products: MenuProduct[];
  vegOnly: boolean;
  guestName: string;
  previousOrderDishNames: string[];
  trackedOrder?: OrderRecord | null;
  groupCart: GroupCartEntry[];
  groupMembers: string[];
  kioskMode: boolean;
  openVoiceSignal?: number;
  openGroupSignal?: number;
  onToggleKiosk: () => void;
  onChangeGuestName: (name: string) => void;
  onQuickAddProduct: (product: MenuProduct, qty: number, note?: string) => void;
  onDirectPlaceVoiceOrder?: (
    items: { product: MenuProduct; quantity: number; note?: string }[],
    cookingNotes?: string,
  ) => void;
  onRefreshGroupCart: () => void;
  onJoinGroup: (name: string) => void;
  onUpdateGroupItemQty: (itemId: string, nextQty: number) => void;
  onRemoveGroupItem: (itemId: string) => void;
  onClearGroupCart: () => void;
  onImportGroupCart: (entries: GroupCartEntry[]) => void;
  onSendCombinedGroupOrder?: (entries: GroupCartEntry[], participants: string[]) => void;
}

const LANG_OPTIONS: {
  code: 'en' | 'ml' | 'hi' | 'ar';
  label: string;
  locale: string;
  sample: string;
}[] = [
  {
    code: 'en',
    label: 'English',
    locale: 'en-IN',
    sample: 'Two chicken biriyani less spicy and one mango cooler',
  },
  {
    code: 'ml',
    label: 'മലയാളം',
    locale: 'ml-IN',
    sample: 'രണ്ട് ചിക്കൻ ബിരിയാണി ഒന്ന് മാംഗോ കൂളർ',
  },
  {
    code: 'hi',
    label: 'हिन्दी',
    locale: 'hi-IN',
    sample: 'दो बटर चिकन और एक गार्लिक नान',
  },
  {
    code: 'ar',
    label: 'العربية',
    locale: 'ar-SA',
    sample: 'اثنان برياني دجاج وواحد بيتزا مارغريتا',
  },
];

type VoiceParsedItem = {
  productId: string;
  name: string;
  quantity: number;
  note?: string;
  matchedPhrase?: string;
};

type RecItem = { productId: string; name: string; reason: string; tag: string };

const MAX_RECORD_SECONDS = 25;

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Could not read audio recording.'));
    reader.readAsDataURL(blob);
  });
}

function formatTimer(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function pickSupportedAudioMime(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported?.(mime)) return mime;
  }
  return '';
}

export function CustomerAiPanel({
  restaurant,
  table,
  products,
  vegOnly,
  guestName,
  previousOrderDishNames,
  trackedOrder = null,
  groupCart,
  groupMembers,
  kioskMode,
  openVoiceSignal = 0,
  openGroupSignal = 0,
  onToggleKiosk,
  onChangeGuestName,
  onQuickAddProduct,
  onDirectPlaceVoiceOrder,
  onRefreshGroupCart,
  onJoinGroup,
  onUpdateGroupItemQty,
  onRemoveGroupItem,
  onClearGroupCart,
  onImportGroupCart,
  onSendCombinedGroupOrder,
}: CustomerAiPanelProps) {
  const [openTab, setOpenTab] = useState<'none' | 'voice' | 'ai' | 'assistant' | 'group'>('none');
  const [lang, setLang] = useState<'en' | 'ml' | 'hi' | 'ar'>('en');
  const [assistantLang, setAssistantLang] = useState<'en' | 'ml' | 'ar'>('en');
  const [assistantQuery, setAssistantQuery] = useState('');
  const [assistantBusy, setAssistantBusy] = useState(false);
  const [assistantAnswer, setAssistantAnswer] = useState<{
    answer: string;
    matchedProducts: MenuProduct[];
    comboSuggestion: MenuProduct[];
    note: string;
  } | null>(null);
  const [transcript, setTranscript] = useState('');
  const [listening, setListening] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [levels, setLevels] = useState<number[]>(Array(12).fill(0.18));
  const [speakReply, setSpeakReply] = useState(true);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [voiceStatusText, setVoiceStatusText] = useState('');
  const [voiceReply, setVoiceReply] = useState('');
  const [voiceCookingNotes, setVoiceCookingNotes] = useState('');
  const [voiceError, setVoiceError] = useState('');
  const [voiceMatches, setVoiceMatches] = useState<VoiceParsedItem[]>([]);
  const [lastAudioWav, setLastAudioWav] = useState<string | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const [recentPhrases, setRecentPhrases] = useState<string[]>([]);

  const [recBusy, setRecBusy] = useState(false);
  const [recHeadline, setRecHeadline] = useState('');
  const [recItems, setRecItems] = useState<RecItem[]>([]);
  const [recError, setRecError] = useState('');

  const panelRef = useRef<HTMLDivElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const timerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const playbackRef = useRef<HTMLAudioElement | null>(null);
  const discardOnStopRef = useRef(false);

  const cleanupAudioCapture = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    recorderRef.current = null;
    setListening(false);
    setRecordingSeconds(0);
    setLevels(Array(12).fill(0.18));
  }, []);

  useEffect(() => {
    return () => {
      discardOnStopRef.current = true;
      try {
        recorderRef.current?.stop();
      } catch {}
      cleanupAudioCapture();
      playbackRef.current?.pause();
    };
  }, [cleanupAudioCapture]);

  useEffect(() => {
    if (openVoiceSignal > 0) {
      setOpenTab('voice');
      window.setTimeout(() => {
        panelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 60);
    }
  }, [openVoiceSignal]);

  useEffect(() => {
    if (openGroupSignal > 0) {
      setOpenTab('group');
      window.setTimeout(() => {
        panelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 60);
    }
  }, [openGroupSignal]);

  useEffect(() => {
    if (openTab === 'group') {
      onRefreshGroupCart();
    }
  }, [openTab, onRefreshGroupCart]);

  const playWavBase64 = useCallback((wavBase64: string) => {
    try {
      playbackRef.current?.pause();
      const audio = new Audio(`data:audio/wav;base64,${wavBase64}`);
      playbackRef.current = audio;
      setSpeaking(true);
      audio.onended = () => setSpeaking(false);
      audio.onerror = () => setSpeaking(false);
      void audio.play().catch(() => setSpeaking(false));
    } catch {
      setSpeaking(false);
    }
  }, []);

  const replaySpokenReply = async () => {
    if (lastAudioWav) {
      playWavBase64(lastAudioWav);
      return;
    }
    if (!voiceReply.trim()) return;
    setSpeaking(true);
    try {
      const res = await fetch('/api/ai/voice-tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: voiceReply, language: lang }),
      });
      const data = (await res.json()) as { audioWavBase64?: string; error?: string };
      if (!res.ok || !data.audioWavBase64) throw new Error(data.error || 'Voice playback failed.');
      setLastAudioWav(data.audioWavBase64);
      playWavBase64(data.audioWavBase64);
    } catch (err) {
      setSpeaking(false);
      setVoiceError(err instanceof Error ? err.message : 'Unable to play confirmation audio.');
    }
  };

  const buildMenuPayload = () =>
    products
      .filter((p) => p.available)
      .map((p) => ({
        id: p.id,
        name: p.name,
        price: p.discountPrice ?? p.price,
        isVeg: p.isVeg,
      }));

  const applyVoiceResponse = (data: {
    transcript?: string;
    reply?: string;
    cookingNotes?: string;
    items?: VoiceParsedItem[];
    audioWavBase64?: string | null;
  }) => {
    if (data.transcript) {
      setTranscript(data.transcript);
      setRecentPhrases((prev) =>
        [data.transcript!, ...prev.filter((p) => p !== data.transcript)].slice(0, 4),
      );
    }
    setVoiceReply(data.reply || 'Matched dishes from your voice order.');
    setVoiceCookingNotes(data.cookingNotes || '');
    setVoiceMatches(data.items || []);
    setLastAudioWav(data.audioWavBase64 || null);
    if (speakReply && data.audioWavBase64) {
      playWavBase64(data.audioWavBase64);
    }
  };

  const submitVoiceText = async (inputText?: string) => {
    const queryText = (inputText ?? transcript).trim();
    if (!queryText) return;
    setVoiceBusy(true);
    setVoiceStatusText('Matching dishes with Gemini...');
    setVoiceError('');
    setVoiceReply('');
    setVoiceCookingNotes('');
    setVoiceMatches([]);
    setLastAudioWav(null);
    try {
      const res = await fetch('/api/ai/voice-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          transcript: queryText,
          language: lang,
          vegOnly,
          speakReply,
          menu: buildMenuPayload(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Voice parsing failed.');
      applyVoiceResponse(data);
    } catch (err) {
      setVoiceError(err instanceof Error ? err.message : 'Unable to parse voice order.');
    } finally {
      setVoiceBusy(false);
      setVoiceStatusText('');
    }
  };

  const submitVoiceAudioBlob = async (blob: Blob, mimeType: string) => {
    setVoiceBusy(true);
    setVoiceStatusText('Transcribing & matching your order...');
    setVoiceError('');
    setVoiceReply('');
    setVoiceCookingNotes('');
    setVoiceMatches([]);
    setLastAudioWav(null);
    try {
      if (blob.size < 400) {
        throw new Error('Recording was too short. Hold or speak for at least 1–2 seconds.');
      }
      const audioBase64 = await blobToBase64(blob);
      const res = await fetch('/api/ai/voice-audio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audioBase64,
          mimeType: mimeType || blob.type || 'audio/webm',
          language: lang,
          vegOnly,
          speakReply,
          menu: buildMenuPayload(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Voice transcription failed.');
      applyVoiceResponse(data);
    } catch (err) {
      setVoiceError(err instanceof Error ? err.message : 'Unable to process voice recording.');
    } finally {
      setVoiceBusy(false);
      setVoiceStatusText('');
    }
  };

  const stopVoiceCapture = (discard = false) => {
    discardOnStopRef.current = discard;
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop();
      } catch {
        cleanupAudioCapture();
      }
    } else {
      cleanupAudioCapture();
    }
  };

  const startBrowserSpeechFallback = () => {
    const w = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onerror: () => void;
        onend: () => void;
        start: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onerror: () => void;
        onend: () => void;
        start: () => void;
      };
    };
    const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SR) {
      setVoiceError(
        'Microphone recording is not supported in this browser. Type your order or tap a sample phrase below.',
      );
      return;
    }
    setVoiceError('');
    const recog = new SR();
    recog.lang = LANG_OPTIONS.find((l) => l.code === lang)?.locale || 'en-IN';
    recog.interimResults = false;
    setListening(true);
    recog.onresult = (e) => {
      const text = e.results?.[0]?.[0]?.transcript || '';
      setTranscript(text);
      if (text.trim()) void submitVoiceText(text);
    };
    recog.onerror = () => {
      setListening(false);
      setVoiceError('Microphone capture stopped. Please allow mic permission or type your order.');
    };
    recog.onend = () => setListening(false);
    recog.start();
  };

  const startVoiceCapture = async () => {
    if (listening) {
      stopVoiceCapture(false);
      return;
    }

    setVoiceError('');
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      startBrowserSpeechFallback();
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      discardOnStopRef.current = false;
      chunksRef.current = [];

      const mimeType = pickSupportedAudioMime();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      recorderRef.current = recorder;

      // Live audio waveform bars via Web Audio API
      try {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          audioCtxRef.current = ctx;
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 64;
          source.connect(analyser);
          const dataArray = new Uint8Array(analyser.frequencyBinCount);
          const tick = () => {
            analyser.getByteFrequencyData(dataArray);
            const bars: number[] = [];
            for (let i = 0; i < 12; i += 1) {
              const raw = dataArray[i] || 0;
              bars.push(Math.max(0.14, Math.min(1, raw / 180)));
            }
            setLevels(bars);
            rafRef.current = window.requestAnimationFrame(tick);
          };
          rafRef.current = window.requestAnimationFrame(tick);
        }
      } catch {
        // Waveform visualization is optional; continue recording cleanly.
      }

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        const recordedMime = recorder.mimeType || mimeType || 'audio/webm';
        const blob = new Blob(chunksRef.current, { type: recordedMime });
        const shouldDiscard = discardOnStopRef.current;
        cleanupAudioCapture();
        if (!shouldDiscard) {
          void submitVoiceAudioBlob(blob, recordedMime);
        }
      };

      recorder.start();
      setListening(true);
      setRecordingSeconds(0);
      timerRef.current = window.setInterval(() => {
        setRecordingSeconds((prev) => {
          const next = prev + 1;
          if (next >= MAX_RECORD_SECONDS) {
            stopVoiceCapture(false);
          }
          return next;
        });
      }, 1000);
    } catch {
      cleanupAudioCapture();
      setVoiceError(
        'Microphone access was denied or unavailable. Enable microphone permission in your browser, or type your order below.',
      );
    }
  };

  const adjustMatchQty = (idx: number, delta: number) => {
    setVoiceMatches((prev) =>
      prev
        .map((m, i) => (i === idx ? { ...m, quantity: m.quantity + delta } : m))
        .filter((m) => m.quantity > 0),
    );
  };

  const matchedSubtotal = voiceMatches.reduce((sum, m) => {
    const prod = products.find((p) => p.id === m.productId);
    if (!prod) return sum;
    return sum + (prod.discountPrice ?? prod.price) * m.quantity;
  }, 0);

  const fetchRecommendations = async () => {
    setRecBusy(true);
    setRecError('');
    try {
      const res = await fetch('/api/ai/recommendations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'discover',
          vegOnly,
          cartNames: [],
          previousOrders: previousOrderDishNames,
          menu: products
            .filter((p) => p.available)
            .map((p) => ({
              id: p.id,
              name: p.name,
              price: p.discountPrice ?? p.price,
              isVeg: p.isVeg,
              description: p.description,
            })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Recommendations unavailable.');
      setRecHeadline(data.headline || 'Recommended for You');
      setRecItems(data.recommendations || []);
    } catch (err) {
      setRecError(err instanceof Error ? err.message : 'Could not fetch recommendations.');
    } finally {
      setRecBusy(false);
    }
  };

  const smartReorderItems = products
    .filter((p) => p.available && previousOrderDishNames.includes(p.name))
    .slice(0, 3);

  const runMenuAssistant = async (overrideQ?: string) => {
    const q = (overrideQ ?? assistantQuery).trim();
    if (!q) return;
    setAssistantQuery(q);
    setAssistantBusy(true);
    try {
      const res = await fetch('/api/ai/agents/customer-assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: q,
          language: assistantLang,
          vegOnly,
          orgId: restaurant.restaurantId,
          branchId: table.branchId || 'all',
          products: products.map((p) => ({
            id: p.id,
            name: p.name,
            description: p.description,
            ingredients: p.ingredients,
            allergens: p.allergens,
            station: p.station,
            price: p.price,
            discountPrice: p.discountPrice,
            isVeg: p.isVeg,
            available: p.available,
            prepMinutes: p.prepMinutes,
          })),
          trackedOrder: trackedOrder
            ? {
                orderNumber: trackedOrder.orderNumber,
                status: trackedOrder.status,
                estimatedPrepMinutes: trackedOrder.estimatedPrepMinutes,
              }
            : null,
        }),
      });
      if (!res.ok) throw new Error('fallback');
      const data = await res.json();
      const matched = Array.isArray(data.matchedProducts)
        ? (data.matchedProducts as { id: string }[])
            .map((m) => products.find((p) => p.id === m.id))
            .filter((x): x is MenuProduct => Boolean(x))
        : [];
      const combos = Array.isArray(data.comboSuggestion)
        ? (data.comboSuggestion as { id: string }[])
            .map((m) => products.find((p) => p.id === m.id))
            .filter((x): x is MenuProduct => Boolean(x))
        : [];
      setAssistantAnswer({
        answer: data.answer || 'Here are matching dishes.',
        matchedProducts: matched,
        comboSuggestion: combos,
        note: data.note || 'Live menu lookup.',
      });
    } catch {
      const local = matchCustomerMenuQuery({
        query: q,
        language: assistantLang,
        vegOnly,
        products,
        trackedOrder,
      });
      setAssistantAnswer(local);
    } finally {
      setAssistantBusy(false);
    }
  };

  const resolvedVoiceEntries = voiceMatches
    .map((m) => {
      const prod = products.find((p) => p.id === m.productId);
      return prod ? { product: prod, quantity: m.quantity, note: m.note } : null;
    })
    .filter((x): x is { product: MenuProduct; quantity: number; note: string | undefined } => x !== null);

  return (
    <div ref={panelRef} className="space-y-3">
      {/* Compact Toolbar */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setOpenTab((t) => (t === 'voice' ? 'none' : 'voice'))}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl border transition-colors ${
            openTab === 'voice'
              ? 'bg-orange-600 text-white border-orange-600'
              : 'bg-orange-50 text-orange-800 border-orange-200 hover:bg-orange-100'
          }`}
        >
          <Mic className="w-3.5 h-3.5" /> AI Voice Order (EN/മ/हि/ع)
        </button>
        <button
          type="button"
          onClick={() => {
            const next = openTab === 'ai' ? 'none' : 'ai';
            setOpenTab(next);
            if (next === 'ai' && recItems.length === 0) void fetchRecommendations();
          }}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl border transition-colors ${
            openTab === 'ai'
              ? 'bg-slate-900 text-white border-slate-900'
              : 'bg-white text-slate-800 border-slate-200 hover:border-slate-400'
          }`}
        >
          <Sparkles className="w-3.5 h-3.5 text-orange-500" /> AI Picks &amp; Reorder
        </button>
        <button
          type="button"
          onClick={() => setOpenTab((t) => (t === 'assistant' ? 'none' : 'assistant'))}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl border transition-colors ${
            openTab === 'assistant'
              ? 'bg-slate-900 text-white border-slate-900'
              : 'bg-white text-slate-800 border-slate-200 hover:border-slate-400'
          }`}
        >
          <MessageSquare className="w-3.5 h-3.5 text-slate-600" /> Menu Assistant
        </button>
        <button
          type="button"
          onClick={() => setOpenTab((t) => (t === 'group' ? 'none' : 'group'))}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl border transition-colors ${
            openTab === 'group'
              ? 'bg-blue-600 text-white border-blue-600'
              : 'bg-white text-slate-800 border-slate-200 hover:border-blue-300'
          }`}
        >
          <Users className="w-3.5 h-3.5" /> Group Table Cart ({groupCart.length})
        </button>
        <button
          type="button"
          onClick={onToggleKiosk}
          className={`ml-auto inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-xl border transition-colors ${
            kioskMode
              ? 'bg-emerald-600 text-white border-emerald-600'
              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
          }`}
        >
          <Monitor className="w-3.5 h-3.5" /> {kioskMode ? 'Exit Kiosk Mode' : 'Kiosk Mode'}
        </button>
      </div>

      {/* Multi-Language AI Voice Ordering Panel */}
      {openTab === 'voice' && (
        <div className="bg-white border border-orange-200 rounded-2xl p-4 sm:p-5 space-y-4 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Mic className="w-4 h-4 text-orange-600" />
                AI Voice Ordering · Table {table.tableNumber}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Tap Speak, say your dishes in English, Malayalam, Hindi, or Arabic, then add to cart or send straight to the kitchen.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setSpeakReply((v) => !v)}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded-lg border transition-colors ${
                  speakReply
                    ? 'bg-orange-50 text-orange-800 border-orange-200'
                    : 'bg-white text-slate-500 border-slate-200'
                }`}
                title="Toggle spoken confirmation"
              >
                {speakReply ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
                {speakReply ? 'Voice Reply On' : 'Muted'}
              </button>
              <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-lg">
                {LANG_OPTIONS.map((l) => (
                  <button
                    key={l.code}
                    type="button"
                    onClick={() => setLang(l.code)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                      lang === l.code ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                    }`}
                  >
                    {l.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Primary Voice Recorder Stage */}
          <div
            className={`rounded-xl border p-4 flex flex-col sm:flex-row items-center gap-4 transition-colors ${
              listening
                ? 'bg-red-50/70 border-red-200'
                : voiceBusy
                  ? 'bg-orange-50/60 border-orange-200'
                  : 'bg-slate-50 border-slate-200'
            }`}
          >
            <button
              type="button"
              disabled={voiceBusy}
              onClick={() => void startVoiceCapture()}
              className={`w-16 h-16 shrink-0 rounded-full flex items-center justify-center shadow-md transition-all disabled:opacity-50 ${
                listening
                  ? 'bg-red-600 text-white ring-4 ring-red-200 hover:bg-red-700'
                  : 'bg-orange-600 text-white hover:bg-orange-700 hover:scale-105'
              }`}
              aria-label={listening ? 'Stop recording and match order' : 'Start voice order recording'}
            >
              {listening ? <MicOff className="w-7 h-7" /> : <Mic className="w-7 h-7" />}
            </button>

            <div className="flex-1 min-w-0 text-center sm:text-left space-y-1.5 w-full">
              {listening ? (
                <>
                  <div className="flex items-center justify-center sm:justify-start gap-2">
                    <span className="inline-block w-2 h-2 rounded-full bg-red-600 animate-pulse" />
                    <span className="text-sm font-bold text-red-700">
                      Listening… {formatTimer(recordingSeconds)}
                    </span>
                    <span className="text-[11px] text-slate-500">
                      (max {MAX_RECORD_SECONDS}s)
                    </span>
                  </div>
                  <div className="flex items-end justify-center sm:justify-start gap-1 h-7">
                    {levels.map((lvl, idx) => (
                      <span
                        key={idx}
                        className="w-1.5 rounded-full bg-red-500 transition-all duration-75"
                        style={{ height: `${Math.round(lvl * 26)}px` }}
                      />
                    ))}
                  </div>
                  <div className="flex items-center justify-center sm:justify-start gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => stopVoiceCapture(false)}
                      className="px-3.5 py-1.5 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800"
                    >
                      Stop &amp; Match Dishes
                    </button>
                    <button
                      type="button"
                      onClick={() => stopVoiceCapture(true)}
                      className="px-3 py-1.5 text-xs font-medium border border-slate-300 text-slate-700 rounded-lg hover:bg-white"
                    >
                      Cancel
                    </button>
                  </div>
                </>
              ) : voiceBusy ? (
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-orange-800">
                    {voiceStatusText || 'Understanding your voice order…'}
                  </p>
                  <p className="text-xs text-slate-500">
                    Matching quantities, dishes, and cooking notes against today&apos;s live menu.
                  </p>
                </div>
              ) : (
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-slate-900">
                    Tap the microphone to order hands-free
                  </p>
                  <p className="text-xs text-slate-500">
                    Example: &ldquo;{LANG_OPTIONS.find((l) => l.code === lang)?.sample}&rdquo;
                    {vegOnly ? ' · Veg filter active' : ''}
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Type / Edit Transcript Bar */}
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              value={transcript}
              onChange={(e) => setTranscript(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && transcript.trim() && !voiceBusy) {
                  void submitVoiceText();
                }
              }}
              placeholder="Or type your order here in natural speech…"
              className="flex-1 px-3 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-orange-500/30"
            />
            <button
              type="button"
              disabled={voiceBusy || !transcript.trim()}
              onClick={() => void submitVoiceText()}
              className="px-4 py-2.5 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-45 whitespace-nowrap"
            >
              {voiceBusy ? 'Processing…' : 'Match Order'}
            </button>
          </div>

          {/* Sample & Recent Quick Phrases */}
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
            <span>Try sample:</span>
            <button
              type="button"
              onClick={() => {
                const sample = LANG_OPTIONS.find((l) => l.code === lang)?.sample || '';
                setTranscript(sample);
                void submitVoiceText(sample);
              }}
              className="text-orange-600 font-medium hover:underline text-left"
            >
              &ldquo;{LANG_OPTIONS.find((l) => l.code === lang)?.sample}&rdquo;
            </button>
            {recentPhrases.length > 0 && (
              <>
                <span className="text-slate-300">·</span>
                <span className="text-slate-400">Recent:</span>
                {recentPhrases.slice(0, 2).map((phrase) => (
                  <button
                    key={phrase}
                    type="button"
                    onClick={() => {
                      setTranscript(phrase);
                      void submitVoiceText(phrase);
                    }}
                    className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 hover:bg-slate-200 truncate max-w-[180px]"
                  >
                    {phrase}
                  </button>
                ))}
              </>
            )}
          </div>

          {voiceError && (
            <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
              {voiceError}
            </p>
          )}

          {/* Parsed Voice Order Confirmation Card */}
          {voiceReply && (
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-0.5">
                  <p className="text-[11px] font-semibold text-orange-600 uppercase tracking-wide">
                    AI Server Confirmation
                  </p>
                  <p className="text-sm font-medium text-slate-900">{voiceReply}</p>
                  {voiceCookingNotes && (
                    <p className="text-xs text-slate-600">
                      Kitchen Note: <span className="font-medium">{voiceCookingNotes}</span>
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void replaySpokenReply()}
                  disabled={speaking}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium bg-white border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-100 shrink-0 disabled:opacity-50"
                >
                  <Volume2 className="w-3.5 h-3.5 text-orange-600" />
                  {speaking ? 'Playing…' : 'Replay'}
                </button>
              </div>

              {resolvedVoiceEntries.length > 0 && (
                <div className="space-y-2">
                  {voiceMatches.map((m, idx) => {
                    const prod = products.find((p) => p.id === m.productId);
                    if (!prod) return null;
                    const unitPrice = prod.discountPrice ?? prod.price;
                    return (
                      <div
                        key={`${m.productId}-${idx}`}
                        className="flex items-center justify-between gap-2 bg-white border border-slate-200 rounded-lg px-3 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="font-semibold text-slate-900 truncate">
                            {prod.name}
                          </p>
                          <p className="text-[11px] text-slate-500">
                            {formatMoney(unitPrice * m.quantity, restaurant.currency)}
                            {m.note ? ` · ${m.note}` : ''}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => adjustMatchQty(idx, -1)}
                            className="w-6 h-6 inline-flex items-center justify-center rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                            aria-label="Decrease quantity"
                          >
                            <Minus className="w-3 h-3" />
                          </button>
                          <span className="font-mono font-bold text-slate-900 w-5 text-center">
                            {m.quantity}
                          </span>
                          <button
                            type="button"
                            onClick={() => adjustMatchQty(idx, 1)}
                            className="w-6 h-6 inline-flex items-center justify-center rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
                            aria-label="Increase quantity"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setVoiceMatches((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="w-6 h-6 inline-flex items-center justify-center rounded text-slate-400 hover:text-red-600"
                            aria-label="Remove item"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}

                  <div className="flex items-center justify-between text-xs px-1 pt-0.5 text-slate-600">
                    <span>Estimated subtotal ({resolvedVoiceEntries.length} dish{resolvedVoiceEntries.length > 1 ? 'es' : ''})</span>
                    <span className="font-mono font-bold text-slate-900">
                      {formatMoney(matchedSubtotal, restaurant.currency)}
                    </span>
                  </div>

                  <p className="text-[11px] text-slate-500 px-1">
                    Please review matched dishes before sending. Uncertain speech matches are never placed automatically.
                  </p>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        resolvedVoiceEntries.forEach((entry) =>
                          onQuickAddProduct(entry.product, entry.quantity, entry.note),
                        );
                        setVoiceMatches([]);
                        setVoiceReply('');
                        setVoiceCookingNotes('');
                      }}
                      className="inline-flex items-center justify-center gap-1.5 py-2.5 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" /> Add All to Cart
                    </button>
                    {onDirectPlaceVoiceOrder && table.qrActive && (
                      <button
                        type="button"
                        onClick={() => {
                          onDirectPlaceVoiceOrder(resolvedVoiceEntries, voiceCookingNotes || undefined);
                          setVoiceMatches([]);
                          setVoiceReply('');
                          setVoiceCookingNotes('');
                          setTranscript('');
                          setOpenTab('none');
                        }}
                        className="inline-flex items-center justify-center gap-1.5 py-2.5 text-xs font-semibold bg-orange-600 text-white rounded-lg hover:bg-orange-700"
                      >
                        <Send className="w-3.5 h-3.5" /> Send Voice Order Now
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* AI Food Recommendations & Smart Reordering */}
      {openTab === 'ai' && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-4">
          {smartReorderItems.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                <RotateCcw className="w-3.5 h-3.5 text-orange-600" /> Smart Reorder (Previously Ordered)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {smartReorderItems.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => onQuickAddProduct(p, 1)}
                    className="text-left border border-slate-200 rounded-lg px-3 py-2 hover:border-orange-400 transition-colors"
                  >
                    <p className="text-xs font-semibold text-slate-900 truncate">{p.name}</p>
                    <p className="text-[11px] font-mono text-orange-600 mt-0.5">
                      {formatMoney(p.discountPrice ?? p.price, restaurant.currency)} · + Reorder
                    </p>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-orange-500" />
                {recHeadline || 'AI Personalized Dish Picks'}
              </h3>
              <button
                type="button"
                disabled={recBusy}
                onClick={() => void fetchRecommendations()}
                className="text-xs font-medium text-orange-600 hover:underline"
              >
                {recBusy ? 'Thinking...' : 'Refresh Picks'}
              </button>
            </div>
            {recError && (
              <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                {recError}
              </p>
            )}
            {recItems.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                {recItems.map((rec) => {
                  const prod = products.find((p) => p.id === rec.productId);
                  if (!prod) return null;
                  return (
                    <div
                      key={rec.productId}
                      className="border border-slate-200 rounded-lg p-3 flex flex-col justify-between gap-2 bg-slate-50/70"
                    >
                      <div>
                        <p className="text-[11px] font-semibold text-orange-600">{rec.tag}</p>
                        <p className="text-xs font-bold text-slate-900 mt-0.5">{prod.name}</p>
                        <p className="text-[11px] text-slate-600 mt-1">{rec.reason}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => onQuickAddProduct(prod, 1)}
                        className="w-full py-1.5 text-xs font-semibold bg-slate-900 text-white rounded-md hover:bg-slate-800"
                      >
                        Add · {formatMoney(prod.discountPrice ?? prod.price, restaurant.currency)}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Optional Multilingual Menu, Allergen, Combo & Order Status Assistant */}
      {openTab === 'assistant' && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Optional Menu Assistant</h3>
              <p className="text-xs text-slate-500">
                Search naturally, check verified allergens, build combos, or check live order status. Works even without external AI.
              </p>
            </div>
            <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-lg">
              {([
                { code: 'en', label: 'EN' },
                { code: 'ml', label: 'മ' },
                { code: 'ar', label: 'ع' },
              ] as const).map((l) => (
                <button
                  key={l.code}
                  type="button"
                  onClick={() => setAssistantLang(l.code)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md ${
                    assistantLang === l.code ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  {l.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5 text-[11px]">
            {[
              'Suggest a veg dish with a drink',
              'Check allergens for burgers',
              'Where is my order?',
              'Combo meal suggestions',
            ].map((prompt) => (
              <button
                key={prompt}
                type="button"
                onClick={() => void runMenuAssistant(prompt)}
                className="px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-400"
              >
                {prompt}
              </button>
            ))}
          </div>

          <div className="flex gap-2">
            <input
              value={assistantQuery}
              onChange={(e) => setAssistantQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && assistantQuery.trim()) void runMenuAssistant();
              }}
              placeholder="Ask about dishes, veg options, allergens, combos, or order status..."
              className="flex-1 px-3 py-2 text-xs border border-slate-200 rounded-lg"
            />
            <button
              type="button"
              disabled={assistantBusy || !assistantQuery.trim()}
              onClick={() => void runMenuAssistant()}
              className="px-3.5 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg disabled:opacity-45"
            >
              {assistantBusy ? 'Checking…' : 'Ask'}
            </button>
          </div>

          {assistantAnswer && (
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-2.5 text-xs">
              <p className="text-slate-800">{assistantAnswer.answer}</p>
              <p className="text-[11px] text-slate-500">{assistantAnswer.note}</p>
              {assistantAnswer.matchedProducts.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {assistantAnswer.matchedProducts.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => onQuickAddProduct(p, 1)}
                      className="text-left bg-white border border-slate-200 rounded-lg p-2.5 hover:border-slate-400"
                    >
                      <p className="font-semibold text-slate-900 truncate">{p.name}</p>
                      <p className="text-[11px] font-mono text-slate-600 mt-0.5">
                        {formatMoney(p.discountPrice ?? p.price, restaurant.currency)} · + Add
                      </p>
                    </button>
                  ))}
                </div>
              )}
              {assistantAnswer.comboSuggestion.length > 0 && (
                <div className="pt-2 border-t border-slate-200">
                  <p className="font-semibold text-slate-700 mb-1.5">Suggested Pairings</p>
                  <div className="flex flex-wrap gap-2">
                    {assistantAnswer.comboSuggestion.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => onQuickAddProduct(c, 1)}
                        className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 text-slate-800 hover:border-orange-400"
                      >
                        + {c.name} ({formatMoney(c.discountPrice ?? c.price, restaurant.currency)})
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Group Ordering Shared Table Basket */}
      {openTab === 'group' && (
        <GroupOrderPanel
          restaurant={restaurant}
          table={table}
          guestName={guestName}
          groupCart={groupCart}
          groupMembers={groupMembers}
          onChangeGuestName={onChangeGuestName}
          onJoinGroup={onJoinGroup}
          onUpdateItemQty={onUpdateGroupItemQty}
          onRemoveItem={onRemoveGroupItem}
          onClearGroupCart={onClearGroupCart}
          onImportGroupCart={onImportGroupCart}
          onSendCombinedOrder={onSendCombinedGroupOrder}
        />
      )}
    </div>
  );
}
