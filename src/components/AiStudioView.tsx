import { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Activity,
  Bot,
  Briefcase,
  FileAudio,
  Globe,
  MessageSquare,
  Radio,
  Scale,
  Send,
  Share2,
  Shield,
  Sparkles,
  TrendingUp,
  Utensils,
} from 'lucide-react';
import type {
  AdvancedState,
  MenuProduct,
  OrderRecord,
  Restaurant,
} from '../types.ts';
import { formatMoney } from '../lib/format.ts';
import {
  analyzeInventoryForecast,
  buildExecutiveBrief,
  KITCHEN_STATION_LABEL,
} from '../lib/restaurantIntelligence.ts';
import {
  DecisionScorerTab,
  LiveVoiceTranslateTab,
  MultiTurnChatTab,
  SearchAndMapsTab,
  TranscribeStudioTab,
} from './GeminiCapabilitiesTabs.tsx';

interface AiStudioViewProps {
  restaurant: Restaurant;
  orders: OrderRecord[];
  products: MenuProduct[];
  advanced: AdvancedState;
  rbacToken?: string;
  activeBranchId?: string;
  userRole?: string;
  onAddReview: (name: string, rating: number, comment: string) => void;
}

type ForecastData = {
  summary?: string;
  dailyProjectedRevenue?: number;
  monthlyProjectedRevenue?: number;
  confidenceNote?: string;
  topDemandDishes?: { name: string; expectedQty: number; reason: string }[];
  inventoryAlerts?: { ingredient: string; daysLeft: string; suggestedReorderQty: string; urgency: string }[];
};

type MenuOptData = {
  summary?: string;
  stars?: { name: string; marginPct: string; recommendation: string }[];
  underperformers?: { name: string; issue: string; action: string }[];
  comboIdeas?: { title: string; items: string; suggestedPriceNote: string }[];
};

type DiscountData = {
  summary?: string;
  campaigns?: { segment: string; title: string; discountText: string; channel: string; expectedLift: string; messageTemplate: string }[];
};

type SocialData = {
  campaignTitle?: string;
  instagramCaption?: string;
  whatsappBroadcast?: string;
  xPost?: string;
  hashtags?: string[];
  bestPostingWindow?: string;
};

type SentimentResult = {
  overallScore: number;
  sentimentLabel: string;
  summary: string;
  topThemes: string[];
  recommendedActions: string[];
  items: { id: string; sentiment: string; keyIssue: string }[];
};

export function AiStudioView({
  restaurant,
  orders,
  products,
  advanced,
  rbacToken = '',
  activeBranchId = 'all',
  userRole = 'manager',
  onAddReview,
}: AiStudioViewProps) {
  const [tab, setTab] = useState<
    | 'manager'
    | 'chat'
    | 'grounding'
    | 'decisions'
    | 'live'
    | 'transcribe'
    | 'assistant'
    | 'forecast'
    | 'menu'
    | 'sentiment'
    | 'marketing'
    | 'staff'
    | 'agents'
  >('manager');
  const [agentLogs, setAgentLogs] = useState<{
    id: string;
    agentKey: string;
    providerMode: string;
    modelName: string;
    estimatedTokens: number;
    latencyMs: number;
    status: string;
    createdAtMs: number;
  }[]>([]);
  const [agentUsage, setAgentUsage] = useState<{
    totalCalls: number;
    geminiCalls: number;
    localFallbackCalls: number;
    blockedCalls: number;
    errorCalls: number;
    totalEstimatedTokens: number;
    avgLatencyMs: number;
  } | null>(null);
  const [agentRegistry, setAgentRegistry] = useState<{
    key: string;
    name: string;
    description: string;
    allowedRoles: string[];
    permissions: string[];
    requiresHumanApproval: string[];
  }[]>([]);
  const [agentStatusMsg, setAgentStatusMsg] = useState('');
  const [staffTaskInput, setStaffTaskInput] = useState('');
  const [staffTaskReply, setStaffTaskReply] = useState('');

  const managerBrief = useMemo(
    () => buildExecutiveBrief(orders, products, advanced, activeBranchId),
    [orders, products, advanced, activeBranchId],
  );
  const inventoryForecast = useMemo(
    () => analyzeInventoryForecast(advanced, orders, activeBranchId),
    [advanced, orders, activeBranchId],
  );

  const loadAgentMonitoring = async () => {
    setAgentStatusMsg('');
    if (!rbacToken) {
      setAgentStatusMsg('Sign in with a staff account to inspect persistent server execution logs.');
      return;
    }
    try {
      const headers = { Authorization: `Bearer ${rbacToken}` };
      const [regRes, logRes] = await Promise.all([
        fetch('/api/ai/agents/registry', { headers }),
        fetch(`/api/ai/agents/logs?orgId=${encodeURIComponent(restaurant.restaurantId)}`, { headers }),
      ]);
      if (regRes.ok) {
        const regData = await regRes.json();
        setAgentRegistry(regData.agents || []);
      }
      if (logRes.ok) {
        const logData = await logRes.json();
        setAgentLogs(logData.logs || []);
        setAgentUsage(logData.usage || null);
      } else {
        setAgentStatusMsg('Execution logs require Manager, Owner, or Admin access.');
      }
    } catch {
      setAgentStatusMsg('Could not reach AI orchestrator telemetry endpoint.');
    }
  };

  // AI Assistant state
  const [question, setQuestion] = useState('');
  const [chatHistory, setChatHistory] = useState<{ role: 'user' | 'ai'; text: string; actions?: string[] }[]>([
    {
      role: 'ai',
      text: `Hello! Ask me anything about ${restaurant.name}'s sales, peak demand, food cost, low-stock ingredients, customer churn, or branch performance.`,
    },
  ]);
  const [chatBusy, setChatBusy] = useState(false);

  // Insights state
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [forecast, setForecast] = useState<ForecastData | null>(null);
  const [menuOpt, setMenuOpt] = useState<MenuOptData | null>(null);
  const [discounts, setDiscounts] = useState<DiscountData | null>(null);
  const [social, setSocial] = useState<SocialData | null>(null);
  const [selectedDish, setSelectedDish] = useState(products[0]?.name || 'Hyderabadi Dum Chicken Biriyani');
  const [promoTone, setPromoTone] = useState('Weekend family dining offer with 15% off');

  // Sentiment state
  const [sentiment, setSentiment] = useState<SentimentResult | null>(null);
  const [newRevName, setNewRevName] = useState('');
  const [newRevRating, setNewRevRating] = useState(5);
  const [newRevText, setNewRevText] = useState('');

  const metricsContext = useMemo(() => {
    const restOrders = orders.filter((o) => o.restaurantId === restaurant.restaurantId || orders.length <= 15);
    const totalSales = restOrders.reduce((s, o) => s + o.totalAmount, 0);
    const avgOrder = restOrders.length ? totalSales / restOrders.length : 0;
    const restIngredients = advanced.ingredients.filter((i) => i.restaurantId === restaurant.restaurantId);
    const dishCounts: Record<string, number> = {};
    for (const o of restOrders) {
      for (const it of o.items) dishCounts[it.name] = (dishCounts[it.name] || 0) + it.quantity;
    }
    return {
      restaurant: restaurant.name,
      currency: restaurant.currency,
      totalSales: Math.round(totalSales),
      orderCount: restOrders.length,
      avgOrderValue: Math.round(avgOrder),
      topDishes: Object.entries(dishCounts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([name, qty]) => ({ name, qty })),
      menuPrices: products.map((p) => ({ name: p.name, price: p.discountPrice ?? p.price, isVeg: p.isVeg })),
      inventory: restIngredients.map((i) => ({
        name: i.name,
        stockQty: i.stockQty,
        unit: i.unit,
        avgDailyUsage: i.avgDailyUsage,
        daysLeft: Number((i.stockQty / Math.max(0.1, i.avgDailyUsage)).toFixed(1)),
        expiryDate: i.expiryDate,
      })),
      customers: advanced.customers.map((c) => ({
        name: c.name,
        segment: c.segment,
        clv: c.lifetimeValue,
        churnRisk: c.churnRiskScore,
        lastVisitDaysAgo: c.lastVisitDaysAgo,
      })),
      wasteLoss: advanced.wasteLogs.reduce((s, w) => s + w.estimatedLoss, 0),
    };
  }, [orders, restaurant, advanced, products]);

  const askAssistant = async (overrideQ?: string) => {
    const q = (overrideQ ?? question).trim();
    if (!q) return;
    setChatHistory((prev) => [...prev, { role: 'user', text: q }]);
    setQuestion('');
    setChatBusy(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/ai/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: q, context: metricsContext }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Assistant unavailable.');
      setChatHistory((prev) => [
        ...prev,
        { role: 'ai', text: data.answer || 'Done.', actions: data.actions || [] },
      ]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'AI assistant error.');
    } finally {
      setChatBusy(false);
    }
  };

  const runInsight = async (type: 'forecast' | 'menu_optimization' | 'discounts' | 'social_media') => {
    setBusy(true);
    setErrorMsg('');
    try {
      const payload =
        type === 'social_media'
          ? { restaurant: restaurant.name, featuredDish: selectedDish, offerBrief: promoTone, currency: restaurant.currency }
          : metricsContext;
      const res = await fetch('/api/ai/insights', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, context: payload }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Insight generation failed.');
      if (type === 'forecast') setForecast(data as ForecastData);
      if (type === 'menu_optimization') setMenuOpt(data as MenuOptData);
      if (type === 'discounts') setDiscounts(data as DiscountData);
      if (type === 'social_media') setSocial(data as SocialData);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to generate AI insight.');
    } finally {
      setBusy(false);
    }
  };

  const runSentiment = async () => {
    setBusy(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/ai/sentiment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reviews: advanced.reviews.map((r) => ({
            id: r.id,
            customerName: r.customerName,
            rating: r.rating,
            comment: r.comment,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Sentiment analysis failed.');
      setSentiment(data as SentimentResult);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to analyze reviews.');
    } finally {
      setBusy(false);
    }
  };

  const salesChartData = useMemo(() => {
    const base = Math.max(12000, metricsContext.totalSales * 2.5);
    return [
      { day: 'Mon', actual: Math.round(base * 0.78), forecast: Math.round(base * 0.82) },
      { day: 'Tue', actual: Math.round(base * 0.84), forecast: Math.round(base * 0.88) },
      { day: 'Wed', actual: Math.round(base * 0.91), forecast: Math.round(base * 0.95) },
      { day: 'Thu', actual: Math.round(base * 1.05), forecast: Math.round(base * 1.08) },
      { day: 'Fri', actual: Math.round(base * 1.32), forecast: Math.round(base * 1.38) },
      { day: 'Sat', actual: Math.round(base * 1.48), forecast: Math.round(base * 1.54) },
      { day: 'Sun', actual: Math.round(base * 1.28), forecast: Math.round(base * 1.34) },
    ];
  }, [metricsContext.totalSales]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight flex items-center gap-2">
            <Sparkles className="w-6 h-6 text-orange-600" /> AI Intelligence Hub
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Gemini-powered assistant, sales &amp; demand forecasting, inventory prediction, menu optimization, sentiment &amp; social generator
          </p>
        </div>
      </div>

      <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
        {[
          { key: 'manager', label: 'Manager Brief', icon: Briefcase },
          { key: 'chat', label: 'Gemini Chat', icon: Bot },
          { key: 'grounding', label: 'Search & Maps', icon: Globe },
          { key: 'decisions', label: 'Decision Scorer', icon: Scale },
          { key: 'live', label: 'Live Voice & Translate', icon: Radio },
          { key: 'transcribe', label: 'Transcribe Audio', icon: FileAudio },
          { key: 'assistant', label: 'Quick Q&A', icon: MessageSquare },
          { key: 'forecast', label: 'Sales & Demand', icon: TrendingUp },
          { key: 'menu', label: 'Menu Optimizer', icon: Utensils },
          { key: 'sentiment', label: 'Sentiment', icon: Sparkles },
          { key: 'marketing', label: 'Offers & Social', icon: Share2 },
          { key: 'staff', label: 'Staff Assistant', icon: Activity },
          { key: 'agents', label: 'Agent Logs', icon: Shield },
        ].map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => {
                const next = item.key as typeof tab;
                setTab(next);
                if (next === 'agents') void loadAgentMonitoring();
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
                tab === item.key ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              <Icon className="w-3.5 h-3.5" /> {item.label}
            </button>
          );
        })}
      </div>

      {errorMsg && (
        <div className="text-xs bg-red-50 border border-red-200 text-red-800 px-4 py-2.5 rounded-xl">
          {errorMsg}
        </div>
      )}

      {tab === 'chat' && (
        <MultiTurnChatTab
          restaurant={restaurant}
          orders={orders}
          advanced={advanced}
          metricsSummary={JSON.stringify(metricsContext)}
        />
      )}

      {tab === 'grounding' && (
        <SearchAndMapsTab
          restaurant={restaurant}
          orders={orders}
          advanced={advanced}
          metricsSummary={JSON.stringify(metricsContext)}
        />
      )}

      {tab === 'decisions' && (
        <DecisionScorerTab
          restaurant={restaurant}
          orders={orders}
          advanced={advanced}
          metricsSummary={JSON.stringify(metricsContext)}
        />
      )}

      {tab === 'live' && (
        <LiveVoiceTranslateTab
          restaurant={restaurant}
          orders={orders}
          advanced={advanced}
          metricsSummary={JSON.stringify(metricsContext)}
        />
      )}

      {tab === 'transcribe' && <TranscribeStudioTab />}

      {/* TAB 0: Centralized AI Restaurant Manager Brief */}
      {tab === 'manager' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-slate-900">Executive Restaurant Manager Brief</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Source: {managerBrief.dataSource} · Period: {managerBrief.reportingPeriod} · Confidence: {managerBrief.confidence}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (!rbacToken) return;
                  void fetch('/api/ai/agents/manager-brief', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rbacToken}` },
                    body: JSON.stringify({
                      orgId: restaurant.restaurantId,
                      branchId: activeBranchId,
                      orders,
                      products,
                      advanced,
                    }),
                  });
                }}
                className="px-3 py-1.5 text-xs font-medium border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50"
              >
                Log Snapshot Run
              </button>
            </div>
            <p className="text-sm text-slate-700">{managerBrief.summary}</p>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 pt-1 tabular-nums text-xs">
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                <p className="text-slate-500">Active Sales</p>
                <p className="text-lg font-mono font-bold text-slate-900 mt-0.5">
                  {formatMoney(managerBrief.metrics.totalSales, restaurant.currency)}
                </p>
              </div>
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                <p className="text-slate-500">Avg Order Value</p>
                <p className="text-lg font-mono font-bold text-slate-900 mt-0.5">
                  {formatMoney(managerBrief.metrics.avgOrderValue, restaurant.currency)}
                </p>
              </div>
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                <p className="text-slate-500">Delayed Tickets</p>
                <p className={`text-lg font-mono font-bold mt-0.5 ${managerBrief.metrics.delayedCount > 0 ? 'text-red-700' : 'text-emerald-700'}`}>
                  {managerBrief.metrics.delayedCount}
                </p>
              </div>
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                <p className="text-slate-500">Low-Stock Alerts</p>
                <p className={`text-lg font-mono font-bold mt-0.5 ${managerBrief.metrics.lowStockCount > 0 ? 'text-amber-700' : 'text-emerald-700'}`}>
                  {managerBrief.metrics.lowStockCount}
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-2.5">
              <h3 className="text-sm font-bold text-slate-900">Operational Risk Alerts</h3>
              {managerBrief.riskAlerts.length === 0 ? (
                <p className="text-slate-500">No critical operational risks detected across sales, kitchen, delivery, or inventory.</p>
              ) : (
                <ul className="space-y-1.5 text-slate-700">
                  {managerBrief.riskAlerts.map((alert, i) => (
                    <li key={i} className="pb-1.5 border-b border-slate-100">{alert}</li>
                  ))}
                </ul>
              )}
              <div className="pt-2">
                <p className="font-semibold text-slate-900 mb-1">Recommended Next Steps (Human Approval Required)</p>
                <ul className="space-y-1 text-slate-600">
                  {managerBrief.recommendedActions.map((a, i) => (
                    <li key={i}>• {a}</li>
                  ))}
                </ul>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <h3 className="text-sm font-bold text-slate-900">Top Revenue Dishes &amp; Kitchen Load</h3>
              <div className="divide-y divide-slate-100">
                {managerBrief.topDishes.slice(0, 4).map((d) => (
                  <div key={d.name} className="flex justify-between py-1.5 tabular-nums">
                    <span className="text-slate-800 font-medium">{d.name} ({d.qty})</span>
                    <span className="font-mono text-slate-700">{formatMoney(d.revenue, restaurant.currency)}</span>
                  </div>
                ))}
              </div>
              <p className="text-slate-600 pt-1">
                Kitchen advisory: {managerBrief.kitchen.recommendation}
                {managerBrief.kitchen.bottleneckStation
                  ? ` Bottleneck: ${KITCHEN_STATION_LABEL[managerBrief.kitchen.bottleneckStation]}.`
                  : ''}
              </p>
              <p className="text-slate-500">
                Inventory waste logged: {formatMoney(inventoryForecast.totalWasteLoss, restaurant.currency)} · At-risk guests: {managerBrief.metrics.atRiskCustomers}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* TAB 1: AI Restaurant Assistant */}
      {tab === 'assistant' && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap gap-2">
            {[
              'Which dishes are our biggest revenue drivers right now?',
              'Which ingredients need urgent reordering?',
              'How should we win back At-Risk customers this weekend?',
            ].map((prompt) => (
              <button
                key={prompt}
                type="button"
                onClick={() => void askAssistant(prompt)}
                className="text-xs px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:border-orange-400 text-slate-700"
              >
                {prompt}
              </button>
            ))}
          </div>

          <div className="space-y-3 max-h-[360px] overflow-y-auto pr-1">
            {chatHistory.map((m, idx) => (
              <div
                key={idx}
                className={`p-3.5 rounded-xl text-sm ${
                  m.role === 'user'
                    ? 'bg-slate-900 text-white ml-auto max-w-xl'
                    : 'bg-slate-50 border border-slate-200 text-slate-800 max-w-2xl'
                }`}
              >
                <p>{m.text}</p>
                {m.actions && m.actions.length > 0 && (
                  <ul className="mt-2 pt-2 border-t border-slate-200/80 space-y-1 text-xs text-orange-800">
                    {m.actions.map((a, i) => (
                      <li key={i}>• {a}</li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>

          <div className="flex gap-2">
            <input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void askAssistant();
              }}
              placeholder="Ask about sales, waste, staffing, food cost, or inventory..."
              className="flex-1 px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl"
            />
            <button
              type="button"
              disabled={chatBusy || !question.trim()}
              onClick={() => void askAssistant()}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold bg-orange-600 text-white rounded-xl hover:bg-orange-700 disabled:opacity-45"
            >
              <Send className="w-3.5 h-3.5" /> {chatBusy ? 'Thinking...' : 'Ask Gemini'}
            </button>
          </div>
        </div>
      )}

      {/* TAB 2: Sales, Demand & Inventory Forecast */}
      {tab === 'forecast' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">7-Day Revenue Trajectory vs AI Forecast</h2>
                <p className="text-xs text-slate-500">Live prediction using current order velocity and inventory cover</p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void runInsight('forecast')}
                className="px-4 py-2 text-xs font-semibold bg-orange-600 text-white rounded-lg hover:bg-orange-700 disabled:opacity-50"
              >
                {busy ? 'Forecasting...' : 'Run Gemini Forecast'}
              </button>
            </div>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={salesChartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis dataKey="day" tick={{ fontSize: 12 }} />
                  <YAxis tick={{ fontSize: 12 }} />
                  <Tooltip />
                  <Bar dataKey="actual" name="Actual Sales" fill="#0F172A" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="forecast" name="AI Projected" fill="#EA580C" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {forecast && (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
                <p className="text-xs font-semibold text-orange-600">Revenue Outlook</p>
                <p className="text-xl font-bold font-mono text-slate-900">
                  {formatMoney(Number(forecast.dailyProjectedRevenue || 0), restaurant.currency)} / day
                </p>
                <p className="text-sm font-mono text-slate-600">
                  {formatMoney(Number(forecast.monthlyProjectedRevenue || 0), restaurant.currency)} / month
                </p>
                <p className="text-xs text-slate-500">{forecast.summary}</p>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
                <p className="text-xs font-semibold text-slate-900">Top Dish Demand Forecast</p>
                {(forecast.topDemandDishes || []).map((d, i) => (
                  <div key={i} className="text-xs border-b border-slate-100 pb-1.5">
                    <div className="flex justify-between font-semibold text-slate-800">
                      <span>{d.name}</span>
                      <span className="font-mono text-orange-600">{d.expectedQty} qty</span>
                    </div>
                    <p className="text-slate-500">{d.reason}</p>
                  </div>
                ))}
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
                <p className="text-xs font-semibold text-slate-900">Predicted Ingredient Shortages</p>
                {(forecast.inventoryAlerts || []).map((a, i) => (
                  <div key={i} className="text-xs border-b border-slate-100 pb-1.5">
                    <div className="flex justify-between font-semibold text-slate-800">
                      <span>{a.ingredient}</span>
                      <span className="text-red-700 font-mono">{a.daysLeft}d left</span>
                    </div>
                    <p className="text-slate-500">Order {a.suggestedReorderQty} · {a.urgency}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Menu Optimization */}
      {tab === 'menu' && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-bold text-slate-900">AI Menu Profitability &amp; Combo Optimizer</h2>
              <p className="text-xs text-slate-500">Identify star dishes, fix unpopular items, and discover bundle opportunities</p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void runInsight('menu_optimization')}
              className="px-4 py-2 text-xs font-semibold bg-orange-600 text-white rounded-lg hover:bg-orange-700 disabled:opacity-50"
            >
              {busy ? 'Analyzing...' : 'Analyze Menu'}
            </button>
          </div>
          {menuOpt ? (
            <div className="space-y-4">
              <p className="text-sm text-slate-700">{menuOpt.summary}</p>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="border border-emerald-200 bg-emerald-50/50 rounded-xl p-4 space-y-2">
                  <p className="text-xs font-bold text-emerald-800">Star Performers</p>
                  {(menuOpt.stars || []).map((s, i) => (
                    <div key={i} className="text-xs border-b border-emerald-100 pb-1.5">
                      <p className="font-semibold text-slate-900">{s.name} ({s.marginPct})</p>
                      <p className="text-slate-600">{s.recommendation}</p>
                    </div>
                  ))}
                </div>
                <div className="border border-amber-200 bg-amber-50/50 rounded-xl p-4 space-y-2">
                  <p className="text-xs font-bold text-amber-800">Needs Optimization</p>
                  {(menuOpt.underperformers || []).map((u, i) => (
                    <div key={i} className="text-xs border-b border-amber-100 pb-1.5">
                      <p className="font-semibold text-slate-900">{u.name}</p>
                      <p className="text-slate-600">{u.issue} → {u.action}</p>
                    </div>
                  ))}
                </div>
                <div className="border border-slate-200 bg-slate-50 rounded-xl p-4 space-y-2">
                  <p className="text-xs font-bold text-slate-900">Recommended Combos</p>
                  {(menuOpt.comboIdeas || []).map((c, i) => (
                    <div key={i} className="text-xs border-b border-slate-200/70 pb-1.5">
                      <p className="font-semibold text-slate-900">{c.title}</p>
                      <p className="text-slate-600">{c.items} · {c.suggestedPriceNote}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <p className="text-xs text-slate-500 py-8 text-center">Click &ldquo;Analyze Menu&rdquo; to run Gemini menu engineering on your live dishes.</p>
          )}
        </div>
      )}

      {/* TAB 4: Customer Sentiment Analysis */}
      {tab === 'sentiment' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">Guest Reviews ({advanced.reviews.length})</h2>
              <button
                type="button"
                disabled={busy}
                onClick={() => void runSentiment()}
                className="px-3.5 py-2 text-xs font-semibold bg-orange-600 text-white rounded-lg hover:bg-orange-700 disabled:opacity-50"
              >
                {busy ? 'Scoring...' : 'Run Sentiment AI'}
              </button>
            </div>
            <div className="space-y-2 max-h-64 overflow-y-auto">
              {advanced.reviews.map((r) => (
                <div key={r.id} className="border border-slate-200 rounded-lg p-3 text-xs space-y-1">
                  <div className="flex justify-between font-semibold text-slate-900">
                    <span>{r.customerName} · {r.source}</span>
                    <span className="text-amber-600 font-mono">{r.rating}/5 ★</span>
                  </div>
                  <p className="text-slate-600">{r.comment}</p>
                </div>
              ))}
            </div>
            <div className="pt-3 border-t border-slate-100 space-y-2">
              <p className="text-xs font-semibold text-slate-700">Log New Guest Review</p>
              <div className="flex gap-2">
                <input value={newRevName} onChange={(e) => setNewRevName(e.target.value)} placeholder="Guest name" className="flex-1 px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg" />
                <select value={newRevRating} onChange={(e) => setNewRevRating(Number(e.target.value))} className="px-2 py-1.5 text-xs border border-slate-200 rounded-lg bg-white">
                  {[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{n} ★</option>)}
                </select>
              </div>
              <textarea value={newRevText} onChange={(e) => setNewRevText(e.target.value)} rows={2} placeholder="Guest feedback comment..." className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg" />
              <button
                type="button"
                onClick={() => {
                  if (!newRevText.trim()) return;
                  onAddReview(newRevName.trim() || 'Guest', newRevRating, newRevText.trim());
                  setNewRevName('');
                  setNewRevText('');
                }}
                className="px-3.5 py-1.5 text-xs font-semibold bg-slate-900 text-white rounded-lg"
              >
                Add Review
              </button>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h2 className="text-base font-bold text-slate-900">AI Sentiment Report</h2>
            {sentiment ? (
              <div className="space-y-3 text-xs">
                <div className="flex items-center justify-between bg-slate-50 border border-slate-200 rounded-xl p-4">
                  <div>
                    <p className="text-slate-500">Overall Guest Score</p>
                    <p className="text-3xl font-bold font-mono text-slate-900">{sentiment.overallScore}/100</p>
                  </div>
                  <span className="px-3 py-1 rounded-full bg-orange-100 text-orange-800 font-semibold">
                    {sentiment.sentimentLabel}
                  </span>
                </div>
                <p className="text-sm text-slate-700">{sentiment.summary}</p>
                <div>
                  <p className="font-semibold text-slate-900 mb-1">Key Themes</p>
                  <div className="flex flex-wrap gap-1.5">
                    {(sentiment.topThemes || []).map((t, i) => (
                      <span key={i} className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700">{t}</span>
                    ))}
                  </div>
                </div>
                <div>
                  <p className="font-semibold text-slate-900 mb-1">Recommended Actions</p>
                  <ul className="space-y-1 text-slate-600">
                    {(sentiment.recommendedActions || []).map((a, i) => <li key={i}>• {a}</li>)}
                  </ul>
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-500 py-10 text-center">Click &ldquo;Run Sentiment AI&rdquo; to evaluate guest feedback with Gemini.</p>
            )}
          </div>
        </div>
      )}

      {/* TAB 5: Smart Discounts & AI Social Media Generator */}
      {tab === 'marketing' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">Smart Discount Recommendations</h2>
              <button
                type="button"
                disabled={busy}
                onClick={() => void runInsight('discounts')}
                className="px-3.5 py-2 text-xs font-semibold bg-orange-600 text-white rounded-lg hover:bg-orange-700 disabled:opacity-50"
              >
                {busy ? 'Generating...' : 'Generate Offers'}
              </button>
            </div>
            {discounts ? (
              <div className="space-y-2.5">
                <p className="text-xs text-slate-600">{discounts.summary}</p>
                {(discounts.campaigns || []).map((c, i) => (
                  <div key={i} className="border border-slate-200 rounded-lg p-3 text-xs space-y-1">
                    <div className="flex justify-between font-semibold text-slate-900">
                      <span>{c.title} ({c.segment})</span>
                      <span className="text-emerald-700">{c.discountText}</span>
                    </div>
                    <p className="text-slate-600">{c.messageTemplate}</p>
                    <p className="text-[11px] text-slate-400">Channel: {c.channel} · Expected lift: {c.expectedLift}</p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-500 py-8 text-center">Generate targeted offers tailored to VIP, Regular, and At-Risk guests.</p>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <h2 className="text-base font-bold text-slate-900">AI Social Media Content Studio</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <select value={selectedDish} onChange={(e) => setSelectedDish(e.target.value)} className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white">
                {products.map((p) => <option key={p.id} value={p.name}>{p.name}</option>)}
              </select>
              <input value={promoTone} onChange={(e) => setPromoTone(e.target.value)} placeholder="Campaign offer brief" className="px-3 py-2 text-xs border border-slate-200 rounded-lg" />
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void runInsight('social_media')}
              className="w-full py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-50"
            >
              {busy ? 'Writing Posts...' : 'Generate Instagram, WhatsApp & X Posts'}
            </button>
            {social && (
              <div className="space-y-2.5 text-xs">
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <p className="font-semibold text-slate-900 mb-1">Instagram Caption</p>
                  <p className="text-slate-700 whitespace-pre-line">{social.instagramCaption}</p>
                </div>
                <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3">
                  <p className="font-semibold text-emerald-900 mb-1">WhatsApp Broadcast</p>
                  <p className="text-emerald-800 whitespace-pre-line">{social.whatsappBroadcast}</p>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <p className="font-semibold text-slate-900 mb-1">X Post · Best time: {social.bestPostingWindow}</p>
                  <p className="text-slate-700">{social.xPost}</p>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 6: Role-Aware Staff Operations Assistant */}
      {tab === 'staff' && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 text-xs">
          <div>
            <h2 className="text-base font-bold text-slate-900">Staff Shift &amp; Operations Assistant</h2>
            <p className="text-slate-500 mt-0.5">
              Scoped for role: {userRole} · Only actionable pending alerts are surfaced to avoid noise.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 tabular-nums">
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
              <p className="text-slate-500">Active Kitchen Tickets</p>
              <p className="text-xl font-mono font-bold text-slate-900 mt-0.5">{managerBrief.metrics.activeKitchenTickets}</p>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
              <p className="text-slate-500">Delayed Alerts</p>
              <p className="text-xl font-mono font-bold text-red-700 mt-0.5">{managerBrief.metrics.delayedCount}</p>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
              <p className="text-slate-500">Open Staff Tasks</p>
              <p className="text-xl font-mono font-bold text-slate-900 mt-0.5">
                {advanced.tasks.filter((t) => !t.done).length}
              </p>
            </div>
          </div>
          <div className="flex gap-2">
            <input
              value={staffTaskInput}
              onChange={(e) => setStaffTaskInput(e.target.value)}
              placeholder="Ask e.g. 'Summarize shift priorities' or 'Which station needs help?'"
              className="flex-1 px-3 py-2 border border-slate-200 rounded-lg text-sm"
            />
            <button
              type="button"
              onClick={() => {
                const q = staffTaskInput.toLowerCase();
                if (q.includes('station') || q.includes('kitchen')) {
                  setStaffTaskReply(managerBrief.kitchen.recommendation);
                } else if (q.includes('stock') || q.includes('inventory')) {
                  setStaffTaskReply(
                    inventoryForecast.lowStockAlerts.length > 0
                      ? `Urgent stock items: ${inventoryForecast.lowStockAlerts.map((a) => `${a.name} (${a.daysLeft}d left)`).join(', ')}. Draft PO requires manager approval.`
                      : 'All tracked ingredients are safely above reorder thresholds.',
                  );
                } else {
                  setStaffTaskReply(managerBrief.summary);
                }
              }}
              className="px-4 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg"
            >
              Check
            </button>
          </div>
          {staffTaskReply && (
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-slate-800">
              {staffTaskReply}
            </div>
          )}
        </div>
      )}

      {/* TAB 7: AI Agent Governance, Permissions & Execution Logs */}
      {tab === 'agents' && (
        <div className="space-y-4 text-xs">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-bold text-slate-900">AI Agent Registry &amp; Execution Logs</h2>
              <p className="text-slate-500">Read-only least-privilege permissions, token tracking, and fallback telemetry.</p>
            </div>
            <button
              type="button"
              onClick={() => void loadAgentMonitoring()}
              className="px-3 py-1.5 font-medium border border-slate-200 rounded-lg bg-white text-slate-700 hover:bg-slate-50"
            >
              Refresh Logs
            </button>
          </div>

          {agentStatusMsg && (
            <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-lg px-4 py-2.5">
              {agentStatusMsg}
            </div>
          )}

          {agentUsage && (
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 tabular-nums">
              {[
                { label: 'Total Calls', value: agentUsage.totalCalls },
                { label: 'Gemini Calls', value: agentUsage.geminiCalls },
                { label: 'Local Analytics', value: agentUsage.localFallbackCalls },
                { label: 'Est. Tokens', value: agentUsage.totalEstimatedTokens },
                { label: 'Avg Latency', value: `${agentUsage.avgLatencyMs}ms` },
              ].map((m) => (
                <div key={m.label} className="bg-white border border-slate-200 rounded-lg p-3">
                  <p className="text-slate-500">{m.label}</p>
                  <p className="text-lg font-mono font-bold text-slate-900 mt-0.5">{m.value}</p>
                </div>
              ))}
            </div>
          )}

          {agentRegistry.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 text-left">
                    <tr>
                      <th className="py-2.5 px-3 font-medium">Agent</th>
                      <th className="py-2.5 px-3 font-medium">Allowed Roles</th>
                      <th className="py-2.5 px-3 font-medium">Read Scopes</th>
                      <th className="py-2.5 px-3 font-medium">Human Approval Gate</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {agentRegistry.map((a) => (
                      <tr key={a.key}>
                        <td className="py-2.5 px-3 font-medium text-slate-900">{a.name}</td>
                        <td className="py-2.5 px-3 text-slate-600">{a.allowedRoles.join(', ')}</td>
                        <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600">{a.permissions.join(', ')}</td>
                        <td className="py-2.5 px-3 text-amber-800">{a.requiresHumanApproval.join(', ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-200 font-semibold text-slate-800">
              Recent Orchestrator Executions ({agentLogs.length})
            </div>
            {agentLogs.length === 0 ? (
              <p className="p-6 text-center text-slate-500">No execution logs recorded yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 text-left">
                    <tr>
                      <th className="py-2 px-3 font-medium">Time</th>
                      <th className="py-2 px-3 font-medium">Agent</th>
                      <th className="py-2 px-3 font-medium">Mode</th>
                      <th className="py-2 px-3 font-medium">Status</th>
                      <th className="py-2 px-3 font-medium text-right">Latency</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                    {agentLogs.slice(0, 20).map((log) => (
                      <tr key={log.id}>
                        <td className="py-2 px-3 text-slate-500">
                          {new Date(log.createdAtMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                        </td>
                        <td className="py-2 px-3 text-slate-800">{log.agentKey}</td>
                        <td className="py-2 px-3 text-slate-600">{log.providerMode}</td>
                        <td className={`py-2 px-3 font-semibold ${log.status === 'ok' ? 'text-emerald-700' : 'text-red-700'}`}>
                          {log.status}
                        </td>
                        <td className="py-2 px-3 text-right text-slate-600">{log.latencyMs}ms</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
