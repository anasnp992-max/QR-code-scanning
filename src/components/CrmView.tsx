import { useState } from 'react';
import { Gift, Heart, MessageCircle, Play, Users, Zap } from 'lucide-react';
import type { AdvancedState, Restaurant } from '../types.ts';
import { formatMoney } from '../lib/format.ts';

interface CrmViewProps {
  restaurant: Restaurant;
  advanced: AdvancedState;
  onToggleAutomation: (ruleId: string) => void;
  onRunAutomationNow: (ruleId: string) => void;
  onGrantOffer: (customerId: string, bonusPoints: number, summary: string) => void;
}

export function CrmView({
  restaurant,
  advanced,
  onToggleAutomation,
  onRunAutomationNow,
  onGrantOffer,
}: CrmViewProps) {
  const [segmentFilter, setSegmentFilter] = useState<'All' | 'VIP' | 'Regular' | 'At-Risk' | 'New'>('All');
  const [campaignText, setCampaignText] = useState(
    `Hi from ${restaurant.name}! Show this message today for 15% off your favorite dish & a complimentary dessert.`,
  );
  const [feedback, setFeedback] = useState('');

  const filtered = advanced.customers.filter((c) =>
    segmentFilter === 'All' ? true : c.segment === segmentFilter,
  );
  const atRiskCount = advanced.customers.filter((c) => c.churnRiskScore >= 60).length;
  const totalClv = advanced.customers.reduce((s, c) => s + c.lifetimeValue, 0);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight flex items-center gap-2">
          <Heart className="w-6 h-6 text-orange-600" /> CRM, Loyalty &amp; Smart Automation
        </h1>
        <p className="text-sm text-slate-500 mt-0.5">
          Customer lifetime value, segmentation, churn prediction, birthday offers, referrals, WhatsApp campaigns &amp; automated workflows
        </p>
      </div>

      {feedback && <div className="text-xs bg-slate-900 text-white px-4 py-2.5 rounded-xl">{feedback}</div>}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Total Customer CLV</p>
          <p className="text-2xl font-bold font-mono text-slate-900 mt-1">{formatMoney(totalClv, restaurant.currency)}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">VIP Members</p>
          <p className="text-2xl font-bold font-mono text-orange-600 mt-1">
            {advanced.customers.filter((c) => c.segment === 'VIP').length}
          </p>
        </div>
        <div className="bg-white border border-red-200 rounded-xl p-4">
          <p className="text-xs text-red-700 font-medium">High Churn Risk</p>
          <p className="text-2xl font-bold font-mono text-red-700 mt-1">{atRiskCount}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Active Automations</p>
          <p className="text-2xl font-bold font-mono text-emerald-700 mt-1">
            {advanced.automationRules.filter((r) => r.enabled).length} / {advanced.automationRules.length}
          </p>
        </div>
      </div>

      {/* Customer Segmentation & CLV Table */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <Users className="w-4 h-4 text-orange-600" /> Customer Retention &amp; Churn Risk
          </h2>
          <div className="flex gap-1 bg-slate-100 p-1 rounded-lg">
            {(['All', 'VIP', 'Regular', 'At-Risk', 'New'] as const).map((seg) => (
              <button
                key={seg}
                type="button"
                onClick={() => setSegmentFilter(seg)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md ${
                  segmentFilter === seg ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                {seg}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 text-left">
              <tr>
                <th className="py-2.5 px-3 font-medium">Guest / Tier</th>
                <th className="py-2.5 px-3 font-medium">Segment</th>
                <th className="py-2.5 px-3 font-medium text-right">CLV</th>
                <th className="py-2.5 px-3 font-medium text-right">Wallet / Pts</th>
                <th className="py-2.5 px-3 font-medium text-right">Churn Risk</th>
                <th className="py-2.5 px-3 font-medium">Referral</th>
                <th className="py-2.5 px-3 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((c) => {
                const waUrl = `https://wa.me/${c.phone.replace(/\D/g, '')}?text=${encodeURIComponent(campaignText)}`;
                return (
                  <tr key={c.id} className="hover:bg-slate-50">
                    <td className="py-3 px-3">
                      <p className="font-semibold text-slate-900">{c.name}</p>
                      <p className="text-[11px] text-slate-500">
                        {c.tier} · {c.visitsCount} visits {c.birthday ? '· Birthday Soon 🎂' : ''} {c.anniversary ? '· Anniversary Soon' : ''}
                      </p>
                    </td>
                    <td className="py-3 px-3 font-semibold text-slate-700">{c.segment}</td>
                    <td className="py-3 px-3 text-right font-mono font-semibold text-slate-900">
                      {formatMoney(c.lifetimeValue, restaurant.currency)}
                    </td>
                    <td className="py-3 px-3 text-right font-mono text-slate-700">
                      {formatMoney(c.walletBalance, restaurant.currency)} / {c.loyaltyPoints}p
                    </td>
                    <td className={`py-3 px-3 text-right font-mono font-semibold ${c.churnRiskScore >= 60 ? 'text-red-700' : 'text-emerald-700'}`}>
                      {c.churnRiskScore}%
                    </td>
                    <td className="py-3 px-3 font-mono text-slate-600">
                      {c.referralCode} ({c.referralsCount})
                    </td>
                    <td className="py-3 px-3 text-right whitespace-nowrap space-x-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          onGrantOffer(c.id, 100, `Sent +100 bonus loyalty points & personalized offer to ${c.name}.`);
                          setFeedback(`Granted +100 loyalty points to ${c.name}.`);
                        }}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded bg-orange-50 text-orange-700 border border-orange-200 font-semibold hover:bg-orange-100"
                      >
                        <Gift className="w-3 h-3" /> +100 pts
                      </button>
                      <a
                        href={waUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-600 text-white font-semibold hover:bg-emerald-700"
                      >
                        <MessageCircle className="w-3 h-3" /> WhatsApp
                      </a>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="pt-3 border-t border-slate-100 space-y-2">
          <label className="text-xs font-semibold text-slate-700">Automated WhatsApp Campaign Template</label>
          <textarea
            rows={2}
            value={campaignText}
            onChange={(e) => setCampaignText(e.target.value)}
            className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
          />
        </div>
      </div>

      {/* Smart Automation Rules & Log */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <Zap className="w-4 h-4 text-orange-600" /> Smart Automation Workflows
          </h2>
          <div className="divide-y divide-slate-100">
            {advanced.automationRules.map((rule) => (
              <div key={rule.id} className="py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs">
                <div className="min-w-0">
                  <p className="font-semibold text-slate-900">
                    {rule.title} <span className="font-normal text-slate-400">· {rule.channel} · {rule.schedule}</span>
                  </p>
                  <p className="text-slate-500">{rule.description}</p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      onRunAutomationNow(rule.id);
                      setFeedback(`Executed "${rule.title}" successfully.`);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 font-medium"
                  >
                    <Play className="w-3 h-3" /> Run Now
                  </button>
                  <button
                    type="button"
                    onClick={() => onToggleAutomation(rule.id)}
                    className={`px-2.5 py-1.5 rounded-lg font-semibold ${
                      rule.enabled ? 'bg-emerald-600 text-white' : 'bg-slate-200 text-slate-600'
                    }`}
                  >
                    {rule.enabled ? 'ON' : 'OFF'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h2 className="text-sm font-bold text-slate-900">Recent Automation Runs</h2>
          <div className="space-y-2.5 max-h-96 overflow-y-auto">
            {advanced.automationEvents.map((ev) => (
              <div key={ev.id} className="text-xs border-b border-slate-100 pb-2">
                <p className="font-semibold text-slate-900">{ev.ruleTitle}</p>
                <p className="text-slate-600 mt-0.5">{ev.summary}</p>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  {ev.channel} · {new Date(ev.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
