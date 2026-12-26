import { useCallback, useEffect, useMemo, useState } from 'react';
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
  AlertCircle,
  CheckCircle2,
  Download,
  Gift,
  Heart,
  LayoutDashboard,
  MessageCircle,
  Plus,
  RefreshCw,
  ScrollText,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Tag,
  Trash2,
  Users,
  X,
  Zap,
} from 'lucide-react';
import type { AdvancedState, Restaurant } from '../types.ts';
import { formatMoney } from '../lib/format.ts';
import { hasEffectivePermission, type EffectiveRbacSession } from '../lib/rbacCatalog.ts';

interface CrmViewProps {
  restaurant: Restaurant;
  advanced: AdvancedState;
  rbacToken?: string;
  rbacSession?: EffectiveRbacSession | null;
  onToggleAutomation?: (ruleId: string) => void;
  onRunAutomationNow?: (ruleId: string) => void;
  onGrantOffer?: (customerId: string, bonusPoints: number, summary: string) => void;
}

type CrmTab =
  | 'dashboard'
  | 'customers'
  | 'loyalty'
  | 'coupons'
  | 'campaigns'
  | 'templates'
  | 'settings'
  | 'logs';

interface CrmSummary {
  engine: 'postgresql' | 'sqlite_fallback';
  totalCustomers: number;
  totalWhatsappNumbers: number;
  marketingOptIn: number;
  marketingOptOut: number;
  newThisMonth: number;
  repeatCustomers: number;
  totalOrders: number;
  totalRevenue: number;
  totalLoyaltyPoints: number;
  messagesSent: number;
  messagesDelivered: number;
  messagesFailed: number;
  campaignConversions: number;
  suppressionCount: number;
  activeRulesCount: number;
  totalRulesCount: number;
  approvedTemplatesCount: number;
  segmentCounts: Record<string, number>;
}

interface CrmCustomerRow {
  id: string;
  customerName: string;
  countryCode: string;
  mobileE164: string;
  whatsappE164: string | null;
  email: string | null;
  totalOrders: number;
  totalSpending: number;
  avgOrderValue: number;
  transactionalConsent: boolean;
  marketingConsent: boolean;
  favoriteItems: { name: string; count: number }[];
  loyaltyPoints: number;
  tier: string;
  segment: string;
  suppressed: boolean;
  lastOrderAtMs: number | null;
  createdAtMs: number;
}

interface LoyaltyConfig {
  enabled: boolean;
  spendUnitAmount: number;
  pointsPerUnit: number;
  redeemPointsUnit: number;
  redeemDiscountAmount: number;
  minRedeemPoints: number;
  welcomeBonusPoints: number;
  milestoneOrderCount: number;
  milestoneBonusPoints: number;
  pointsExpiryDays: number;
}

interface CouponRow {
  id: string;
  code: string;
  title: string;
  discountType: 'percent' | 'flat';
  discountValue: number;
  minOrderAmount: number;
  maxDiscountAmount: number | null;
  usageLimitTotal: number | null;
  usedCount: number;
  active: boolean;
}

interface WaTemplate {
  id: string;
  templateName: string;
  language: string;
  category: 'UTILITY' | 'MARKETING' | 'AUTHENTICATION';
  eventKey: string | null;
  bodyPreview: string;
  approvalStatus: 'approved' | 'pending' | 'rejected';
  active: boolean;
}

interface WaCampaign {
  id: string;
  name: string;
  campaignType: string;
  templateId: string | null;
  status: string;
  estimatedAudience: number;
  sentCount: number;
  deliveredCount: number;
  readCount: number;
  failedCount: number;
  createdAtMs: number;
}

interface WaRule {
  id: string;
  ruleKey: string;
  title: string;
  enabled: boolean;
  templateId: string | null;
  cooldownHours: number;
  maxPerCustomerPer30d: number;
}

interface WaSettingsPublic {
  enabled: boolean;
  phoneNumberId: string;
  wabaId: string;
  graphApiVersion: string;
  hasAccessToken: boolean;
  hasAppSecret: boolean;
  hasWebhookVerifyToken: boolean;
  lastHealthStatus: string | null;
  lastHealthCheckedAtMs: number | null;
  encryptionKeyPersistent: boolean;
}

interface WaMessageLog {
  id: string;
  direction: string;
  messageCategory: string;
  eventKey: string | null;
  templateName: string | null;
  toE164: string;
  status: string;
  errorSummary: string | null;
  createdAtMs: number;
}

interface ConsentLog {
  id: string;
  customerId: string;
  consentType: 'transactional' | 'marketing';
  status: 'granted' | 'withdrawn';
  consentVersion: string;
  consentSource: string;
  phoneE164: string;
  createdAtMs: number;
}

interface SuppressionRow {
  id: string;
  whatsappE164: string;
  reason: string;
  source: string;
  createdAtMs: number;
}

const SEGMENTS = ['All', 'VIP', 'High-Spending', 'Regular', 'At-Risk', 'Inactive', 'New'] as const;

export function CrmView({ restaurant, rbacToken = '', rbacSession }: CrmViewProps) {
  const [tab, setTab] = useState<CrmTab>('dashboard');
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [summary, setSummary] = useState<CrmSummary | null>(null);
  const [customers, setCustomers] = useState<CrmCustomerRow[]>([]);
  const [customerTotal, setCustomerTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [segmentFilter, setSegmentFilter] = useState<string>('All');
  const [consentFilter, setConsentFilter] = useState<'all' | 'granted' | 'declined'>('all');
  const [page, setPage] = useState(1);

  // Customer profile modal
  const [profileOpen, setProfileOpen] = useState(false);
  const [profileData, setProfileData] = useState<{
    customer: CrmCustomerRow;
    orderHistory: { id: string; orderNumber: string; orderStatus: string; totalAmount: number; orderedAtMs: number }[];
    consents: ConsentLog[];
    loyaltyLedger: { id: string; txType: string; pointsDelta: number; balanceAfter: number; summary: string; createdAtMs: number }[];
    messages: WaMessageLog[];
  } | null>(null);
  const [adjustPoints, setAdjustPoints] = useState('50');
  const [adjustReason, setAdjustReason] = useState('Loyalty goodwill bonus');

  // Loyalty settings
  const [loyalty, setLoyalty] = useState<LoyaltyConfig>({
    enabled: true,
    spendUnitAmount: 100,
    pointsPerUnit: 5,
    redeemPointsUnit: 100,
    redeemDiscountAmount: 20,
    minRedeemPoints: 100,
    welcomeBonusPoints: 25,
    milestoneOrderCount: 5,
    milestoneBonusPoints: 50,
    pointsExpiryDays: 365,
  });

  // Coupons
  const [coupons, setCoupons] = useState<CouponRow[]>([]);
  const [newCoupon, setNewCoupon] = useState({
    code: '',
    title: '',
    discountType: 'percent' as 'percent' | 'flat',
    discountValue: '10',
    minOrderAmount: '0',
    maxDiscountAmount: '',
  });
  const [profileBirthday, setProfileBirthday] = useState('');
  const [profileNotes, setProfileNotes] = useState('');

  // WhatsApp
  const [waSettings, setWaSettings] = useState<WaSettingsPublic | null>(null);
  const [waForm, setWaForm] = useState({
    enabled: false,
    phoneNumberId: '',
    wabaId: '',
    graphApiVersion: 'v22.0',
    accessToken: '',
    appSecret: '',
    webhookVerifyToken: '',
  });
  const [testPhone, setTestPhone] = useState('');
  const [testTemplate, setTestTemplate] = useState('order_confirmed');
  const [templates, setTemplates] = useState<WaTemplate[]>([]);
  const [rules, setRules] = useState<WaRule[]>([]);
  const [campaigns, setCampaigns] = useState<WaCampaign[]>([]);
  const [messages, setMessages] = useState<WaMessageLog[]>([]);
  const [consents, setConsents] = useState<ConsentLog[]>([]);
  const [suppression, setSuppression] = useState<SuppressionRow[]>([]);
  const [newSuppressPhone, setNewSuppressPhone] = useState('');

  // Campaign creator
  const [cmpName, setCmpName] = useState('');
  const [cmpType, setCmpType] = useState('discount');
  const [cmpTemplateId, setCmpTemplateId] = useState('');
  const [cmpSegment, setCmpSegment] = useState('All');
  const [cmpMinSpend, setCmpMinSpend] = useState('');
  const [cmpEstimate, setCmpEstimate] = useState<number | null>(null);

  const canEdit = !rbacSession || hasEffectivePermission(rbacSession, 'customer_management', 'edit');
  const canCreate = !rbacSession || hasEffectivePermission(rbacSession, 'customer_management', 'create');
  const canApprove = !rbacSession || hasEffectivePermission(rbacSession, 'customer_management', 'approve');
  const canDelete = !rbacSession || hasEffectivePermission(rbacSession, 'customer_management', 'delete');
  const canExport = !rbacSession || hasEffectivePermission(rbacSession, 'customer_management', 'export');
  const canEditSettings = !rbacSession || hasEffectivePermission(rbacSession, 'settings', 'edit');

  const notify = (kind: 'ok' | 'err', text: string) => {
    setBanner({ kind, text });
    window.setTimeout(() => setBanner(null), 4500);
  };

  const authHeaders = useMemo(
    () => ({
      'Content-Type': 'application/json',
      ...(rbacToken ? { Authorization: `Bearer ${rbacToken}` } : {}),
    }),
    [rbacToken],
  );

  const rId = restaurant.restaurantId;

  const loadCore = useCallback(async () => {
    if (!rbacToken) return;
    try {
      const [sumRes, custRes] = await Promise.all([
        fetch(`/api/crm/summary?restaurantId=${encodeURIComponent(rId)}`, { headers: authHeaders }),
        fetch(
          `/api/crm/customers?restaurantId=${encodeURIComponent(rId)}&search=${encodeURIComponent(search)}&segment=${encodeURIComponent(segmentFilter)}&marketingConsent=${consentFilter}&page=${page}&pageSize=20`,
          { headers: authHeaders },
        ),
      ]);
      if (sumRes.ok) setSummary(await sumRes.json());
      if (custRes.ok) {
        const data = await custRes.json();
        setCustomers(data.customers || []);
        setCustomerTotal(data.total || 0);
      }
    } catch {
      notify('err', 'Unable to load CRM overview.');
    }
  }, [rbacToken, rId, authHeaders, search, segmentFilter, consentFilter, page]);

  const loadTabData = useCallback(
    async (activeTab: CrmTab) => {
      if (!rbacToken) return;
      try {
        if (activeTab === 'loyalty') {
          const r = await fetch(`/api/crm/loyalty/settings?restaurantId=${encodeURIComponent(rId)}`, { headers: authHeaders });
          if (r.ok) setLoyalty(await r.json());
        } else if (activeTab === 'coupons') {
          const r = await fetch(`/api/crm/coupons?restaurantId=${encodeURIComponent(rId)}`, { headers: authHeaders });
          if (r.ok) setCoupons((await r.json()).coupons || []);
        } else if (activeTab === 'campaigns') {
          const [cRes, tRes] = await Promise.all([
            fetch(`/api/crm/whatsapp/campaigns?restaurantId=${encodeURIComponent(rId)}`, { headers: authHeaders }),
            fetch(`/api/crm/whatsapp/templates?restaurantId=${encodeURIComponent(rId)}`, { headers: authHeaders }),
          ]);
          if (cRes.ok) setCampaigns((await cRes.json()).campaigns || []);
          if (tRes.ok) {
            const tpls: WaTemplate[] = (await tRes.json()).templates || [];
            setTemplates(tpls);
            if (!cmpTemplateId) {
              const firstMkt = tpls.find((t) => t.category === 'MARKETING') || tpls[0];
              if (firstMkt) setCmpTemplateId(firstMkt.id);
            }
          }
        } else if (activeTab === 'templates') {
          const [tRes, rRes] = await Promise.all([
            fetch(`/api/crm/whatsapp/templates?restaurantId=${encodeURIComponent(rId)}`, { headers: authHeaders }),
            fetch(`/api/crm/whatsapp/automation-rules?restaurantId=${encodeURIComponent(rId)}`, { headers: authHeaders }),
          ]);
          if (tRes.ok) setTemplates((await tRes.json()).templates || []);
          if (rRes.ok) setRules((await rRes.json()).rules || []);
        } else if (activeTab === 'settings') {
          const [sRes, supRes] = await Promise.all([
            fetch(`/api/crm/whatsapp/settings?restaurantId=${encodeURIComponent(rId)}`, { headers: authHeaders }),
            fetch(`/api/crm/whatsapp/suppression?restaurantId=${encodeURIComponent(rId)}`, { headers: authHeaders }),
          ]);
          if (sRes.ok) {
            const s: WaSettingsPublic = await sRes.json();
            setWaSettings(s);
            setWaForm((prev) => ({
              ...prev,
              enabled: s.enabled,
              phoneNumberId: s.phoneNumberId,
              wabaId: s.wabaId,
              graphApiVersion: s.graphApiVersion || 'v22.0',
              accessToken: '',
              appSecret: '',
              webhookVerifyToken: '',
            }));
          }
          if (supRes.ok) setSuppression((await supRes.json()).suppression || []);
        } else if (activeTab === 'logs') {
          const [mRes, cRes] = await Promise.all([
            fetch(`/api/crm/whatsapp/messages?restaurantId=${encodeURIComponent(rId)}`, { headers: authHeaders }),
            fetch(`/api/crm/consents?restaurantId=${encodeURIComponent(rId)}`, { headers: authHeaders }),
          ]);
          if (mRes.ok) setMessages((await mRes.json()).messages || []);
          if (cRes.ok) setConsents((await cRes.json()).consents || []);
        }
      } catch {
        notify('err', 'Failed loading CRM section data.');
      }
    },
    [rbacToken, rId, authHeaders, cmpTemplateId],
  );

  useEffect(() => {
    void loadCore();
  }, [loadCore]);

  useEffect(() => {
    void loadTabData(tab);
  }, [tab, loadTabData]);

  const openCustomerProfile = async (customerId: string) => {
    try {
      const res = await fetch(
        `/api/crm/customers/${encodeURIComponent(customerId)}?restaurantId=${encodeURIComponent(rId)}`,
        { headers: authHeaders },
      );
      if (!res.ok) {
        notify('err', 'Unable to load customer profile.');
        return;
      }
      const data = await res.json();
      setProfileData(data);
      setProfileBirthday(data?.customer?.birthdayMmdd || '');
      setProfileNotes(data?.customer?.notes || '');
      setProfileOpen(true);
    } catch {
      notify('err', 'Network error loading customer profile.');
    }
  };

  const handleToggleConsent = async (customerId: string, consentType: 'transactional' | 'marketing', nextGranted: boolean) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/crm/customers/${encodeURIComponent(customerId)}/consent`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          restaurantId: rId,
          consentType,
          status: nextGranted ? 'granted' : 'withdrawn',
        }),
      });
      if (!res.ok) {
        notify('err', 'Could not update consent status.');
        return;
      }
      notify('ok', `Updated ${consentType} consent to ${nextGranted ? 'granted' : 'withdrawn'}.`);
      await Promise.all([loadCore(), openCustomerProfile(customerId)]);
    } finally {
      setBusy(false);
    }
  };

  const handleAdjustLoyalty = async () => {
    if (!profileData) return;
    const delta = parseInt(adjustPoints, 10);
    if (!Number.isFinite(delta) || delta === 0) {
      notify('err', 'Enter a non-zero points value.');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/crm/customers/${encodeURIComponent(profileData.customer.id)}/loyalty/adjust`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          restaurantId: rId,
          pointsDelta: delta,
          summary: adjustReason.trim() || 'Manual adjustment',
        }),
      });
      if (!res.ok) {
        notify('err', 'Could not adjust points.');
        return;
      }
      notify('ok', `Updated loyalty balance by ${delta > 0 ? `+${delta}` : delta} pts.`);
      await Promise.all([loadCore(), openCustomerProfile(profileData.customer.id)]);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveProfileFields = async () => {
    if (!profileData) return;
    if (profileBirthday.trim() && !/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(profileBirthday.trim())) {
      notify('err', 'Use MM-DD format for birthday (for example 08-24).');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/crm/customers/${encodeURIComponent(profileData.customer.id)}`, {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({
          restaurantId: rId,
          birthdayMmdd: profileBirthday.trim() || null,
          notes: profileNotes.trim() || null,
        }),
      });
      if (!res.ok) {
        notify('err', 'Could not save customer profile details.');
        return;
      }
      notify('ok', 'Customer profile updated.');
      await Promise.all([loadCore(), openCustomerProfile(profileData.customer.id)]);
    } finally {
      setBusy(false);
    }
  };

  const handleExportCsv = async () => {
    try {
      const res = await fetch(`/api/crm/customers/export?restaurantId=${encodeURIComponent(rId)}`, {
        headers: authHeaders,
      });
      if (!res.ok) {
        notify('err', 'Export denied or failed.');
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `customers-${rId}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      notify('ok', 'Customer CSV exported.');
    } catch {
      notify('err', 'Export failed.');
    }
  };

  const handleSaveLoyalty = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/crm/loyalty/settings', {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ restaurantId: rId, ...loyalty }),
      });
      if (!res.ok) {
        notify('err', 'Failed to save loyalty settings.');
        return;
      }
      setLoyalty(await res.json());
      notify('ok', 'Loyalty program rules saved.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateCoupon = async () => {
    if (!newCoupon.code.trim() || !newCoupon.title.trim()) {
      notify('err', 'Enter coupon code and description.');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/crm/coupons', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          restaurantId: rId,
          code: newCoupon.code.trim().toUpperCase(),
          title: newCoupon.title.trim(),
          discountType: newCoupon.discountType,
          discountValue: Number(newCoupon.discountValue) || 10,
          minOrderAmount: Number(newCoupon.minOrderAmount) || 0,
          maxDiscountAmount: newCoupon.maxDiscountAmount ? Number(newCoupon.maxDiscountAmount) : null,
          active: true,
        }),
      });
      if (!res.ok) {
        notify('err', 'Failed to create coupon.');
        return;
      }
      setNewCoupon({ code: '', title: '', discountType: 'percent', discountValue: '10', minOrderAmount: '0', maxDiscountAmount: '' });
      notify('ok', 'Coupon saved and active for QR checkout.');
      await loadTabData('coupons');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleCoupon = async (c: CouponRow) => {
    const res = await fetch('/api/crm/coupons', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        restaurantId: rId,
        id: c.id,
        code: c.code,
        title: c.title,
        discountType: c.discountType,
        discountValue: c.discountValue,
        minOrderAmount: c.minOrderAmount,
        maxDiscountAmount: c.maxDiscountAmount,
        usageLimitTotal: c.usageLimitTotal,
        active: !c.active,
      }),
    });
    if (res.ok) {
      await loadTabData('coupons');
    }
  };

  const handleDeleteCoupon = async (id: string) => {
    const res = await fetch(`/api/crm/coupons/${encodeURIComponent(id)}?restaurantId=${encodeURIComponent(rId)}`, {
      method: 'DELETE',
      headers: authHeaders,
    });
    if (res.ok) {
      notify('ok', 'Coupon deleted.');
      await loadTabData('coupons');
    }
  };

  const handleEstimateAudience = async () => {
    const res = await fetch('/api/crm/whatsapp/campaigns/estimate', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        restaurantId: rId,
        segments: cmpSegment === 'All' ? [] : [cmpSegment],
        minSpend: cmpMinSpend ? Number(cmpMinSpend) : undefined,
      }),
    });
    if (res.ok) {
      const data = await res.json();
      setCmpEstimate(data.count);
    }
  };

  const handleCreateCampaign = async () => {
    if (!cmpName.trim()) {
      notify('err', 'Enter a campaign name.');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/crm/whatsapp/campaigns', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          restaurantId: rId,
          name: cmpName.trim(),
          campaignType: cmpType,
          templateId: cmpTemplateId || null,
          segmentFilter: {
            segments: cmpSegment === 'All' ? [] : [cmpSegment],
            minSpend: cmpMinSpend ? Number(cmpMinSpend) : undefined,
          },
        }),
      });
      if (!res.ok) {
        notify('err', 'Failed to create campaign.');
        return;
      }
      setCmpName('');
      setCmpEstimate(null);
      notify('ok', 'Campaign created as draft.');
      await loadTabData('campaigns');
    } finally {
      setBusy(false);
    }
  };

  const handleLaunchCampaign = async (campaignId: string) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/crm/whatsapp/campaigns/${encodeURIComponent(campaignId)}/launch`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ restaurantId: rId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify('err', data.error || 'Campaign launch failed.');
        return;
      }
      notify('ok', `Campaign processed: ${data.sent || 0} sent, ${data.failed || 0} failed, ${data.skipped || 0} skipped.`);
      await Promise.all([loadCore(), loadTabData('campaigns')]);
    } finally {
      setBusy(false);
    }
  };

  const handleToggleRule = async (rule: WaRule) => {
    const res = await fetch(`/api/crm/whatsapp/automation-rules/${encodeURIComponent(rule.id)}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ restaurantId: rId, enabled: !rule.enabled }),
    });
    if (res.ok) {
      await loadTabData('templates');
      notify('ok', `Automation rule "${rule.title}" ${!rule.enabled ? 'enabled' : 'disabled'}.`);
    }
  };

  const handleUpdateTemplateApproval = async (tpl: WaTemplate, approvalStatus: WaTemplate['approvalStatus']) => {
    const res = await fetch('/api/crm/whatsapp/templates', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        restaurantId: rId,
        id: tpl.id,
        templateName: tpl.templateName,
        language: tpl.language,
        category: tpl.category,
        eventKey: tpl.eventKey,
        bodyPreview: tpl.bodyPreview,
        variables: [],
        approvalStatus,
        active: tpl.active,
      }),
    });
    if (res.ok) {
      await loadTabData('templates');
      notify('ok', `Template "${tpl.templateName}" marked as ${approvalStatus}.`);
    }
  };

  const handleSaveWaSettings = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/crm/whatsapp/settings', {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          restaurantId: rId,
          enabled: waForm.enabled,
          phoneNumberId: waForm.phoneNumberId,
          wabaId: waForm.wabaId,
          graphApiVersion: waForm.graphApiVersion,
          ...(waForm.accessToken.trim() ? { accessToken: waForm.accessToken.trim() } : {}),
          ...(waForm.appSecret.trim() ? { appSecret: waForm.appSecret.trim() } : {}),
          ...(waForm.webhookVerifyToken.trim() ? { webhookVerifyToken: waForm.webhookVerifyToken.trim() } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify('err', data.error || 'Could not save WhatsApp settings.');
        return;
      }
      setWaSettings(data);
      setWaForm((prev) => ({ ...prev, accessToken: '', appSecret: '', webhookVerifyToken: '' }));
      notify('ok', 'Meta WhatsApp credentials encrypted and saved.');
    } finally {
      setBusy(false);
    }
  };

  const handleTestConnection = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/crm/whatsapp/test-connection', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ restaurantId: rId }),
      });
      const data = await res.json();
      if (data.ok) {
        notify('ok', `Connected to Meta WhatsApp API: ${data.verifiedName || data.displayPhoneNumber || 'OK'}`);
      } else {
        notify('err', `Connection check: ${data.status}`);
      }
      await loadTabData('settings');
    } finally {
      setBusy(false);
    }
  };

  const handleSendTest = async () => {
    if (!testPhone.trim()) {
      notify('err', 'Enter a recipient phone number with country code.');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/crm/whatsapp/send-test', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          restaurantId: rId,
          toPhone: testPhone.trim(),
          templateName: testTemplate,
          languageCode: 'en',
          bodyParameters: ['Guest', 'ORD-TEST', restaurant.name, '250'],
        }),
      });
      const data = await res.json();
      if (data.ok) notify('ok', `Test message sent (${data.providerMessageId || 'queued'}).`);
      else notify('err', data.error || `Send result: ${data.status}`);
    } finally {
      setBusy(false);
    }
  };

  const handleAddSuppression = async () => {
    if (!newSuppressPhone.trim()) return;
    const res = await fetch('/api/crm/whatsapp/suppression', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ restaurantId: rId, whatsappE164: newSuppressPhone.trim(), reason: 'manual_opt_out' }),
    });
    if (res.ok) {
      setNewSuppressPhone('');
      notify('ok', 'Number added to suppression list.');
      await Promise.all([loadCore(), loadTabData('settings')]);
    }
  };

  const handleRemoveSuppression = async (phone: string) => {
    const res = await fetch(
      `/api/crm/whatsapp/suppression?restaurantId=${encodeURIComponent(rId)}&whatsappE164=${encodeURIComponent(phone)}`,
      { method: 'DELETE', headers: authHeaders },
    );
    if (res.ok) {
      notify('ok', 'Number removed from suppression list.');
      await Promise.all([loadCore(), loadTabData('settings')]);
    }
  };

  const segmentChartData = useMemo(() => {
    const counts = summary?.segmentCounts || {};
    return Object.entries(counts).map(([segment, count]) => ({ segment, count }));
  }, [summary]);

  const webhookUrl = typeof window !== 'undefined' ? `${window.location.origin}/api/webhooks/whatsapp` : '/api/webhooks/whatsapp';

  const navTabs: { key: CrmTab; label: string; icon: typeof LayoutDashboard }[] = [
    { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { key: 'customers', label: 'Customers', icon: Users },
    { key: 'loyalty', label: 'Loyalty Program', icon: Gift },
    { key: 'coupons', label: 'Coupons', icon: Tag },
    { key: 'campaigns', label: 'Campaigns', icon: Send },
    { key: 'templates', label: 'Templates & Rules', icon: Zap },
    { key: 'settings', label: 'WhatsApp API', icon: Settings2 },
    { key: 'logs', label: 'Logs & Consent', icon: ScrollText },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight flex items-center gap-2">
            <Heart className="w-6 h-6 text-violet-600" /> Customer CRM &amp; WhatsApp
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Dual-consent customer records, loyalty rewards, live coupons, and Meta WhatsApp Business Cloud API campaigns.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            void loadCore();
            void loadTabData(tab);
          }}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border border-slate-200 bg-white text-slate-700 rounded-lg hover:bg-slate-50 self-start"
        >
          <RefreshCw className="w-3.5 h-3.5" /> Refresh
        </button>
      </div>

      {banner && (
        <div
          className={`flex items-center gap-2 text-xs font-medium px-4 py-3 rounded-xl border ${
            banner.kind === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          {banner.kind === 'ok' ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
          <span>{banner.text}</span>
        </div>
      )}

      {/* Horizontal Sub-Navigation */}
      <div className="flex items-center gap-1 overflow-x-auto pb-1 border-b border-slate-200">
        {navTabs.map((item) => {
          const Icon = item.icon;
          const active = tab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-t-lg whitespace-nowrap border-b-2 transition-colors ${
                active
                  ? 'border-violet-600 text-violet-700 bg-violet-50/50'
                  : 'border-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {item.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: DASHBOARD */}
      {tab === 'dashboard' && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">Total Customers</p>
              <p className="text-2xl font-bold font-mono text-slate-900 mt-1">{summary?.totalCustomers ?? 0}</p>
              <p className="text-[11px] text-slate-500 mt-0.5">{summary?.newThisMonth ?? 0} new in 30d</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">Marketing Opt-In</p>
              <p className="text-2xl font-bold font-mono text-emerald-700 mt-1">{summary?.marketingOptIn ?? 0}</p>
              <p className="text-[11px] text-slate-500 mt-0.5">{summary?.marketingOptOut ?? 0} opted out / declined</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">Customer Revenue</p>
              <p className="text-2xl font-bold font-mono text-slate-900 mt-1">
                {formatMoney(summary?.totalRevenue ?? 0, restaurant.currency)}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {summary?.totalOrders ?? 0} orders · {summary?.repeatCustomers ?? 0} repeat
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">WhatsApp Messages</p>
              <p className="text-2xl font-bold font-mono text-violet-700 mt-1">{summary?.messagesSent ?? 0}</p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {summary?.messagesDelivered ?? 0} delivered · {summary?.messagesFailed ?? 0} failed
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-5">
              <h2 className="text-sm font-bold text-slate-900 mb-3">Customer Segments</h2>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={segmentChartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="segment" tick={{ fontSize: 11, fill: '#475569' }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#475569' }} />
                    <Tooltip />
                    <Bar dataKey="count" fill="#7c3aed" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 text-xs">
              <h2 className="text-sm font-bold text-slate-900">Program Health</h2>
              <div className="flex justify-between py-1.5 border-b border-slate-100">
                <span className="text-slate-600">WhatsApp Numbers</span>
                <span className="font-mono font-semibold text-slate-900">{summary?.totalWhatsappNumbers ?? 0}</span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-100">
                <span className="text-slate-600">Loyalty Points Issued</span>
                <span className="font-mono font-semibold text-slate-900">{summary?.totalLoyaltyPoints ?? 0} pts</span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-100">
                <span className="text-slate-600">Suppression List</span>
                <span className="font-mono font-semibold text-rose-700">{summary?.suppressionCount ?? 0}</span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-100">
                <span className="text-slate-600">Approved Templates</span>
                <span className="font-mono font-semibold text-slate-900">{summary?.approvedTemplatesCount ?? 0}</span>
              </div>
              <div className="flex justify-between py-1.5">
                <span className="text-slate-600">Active Automation Rules</span>
                <span className="font-mono font-semibold text-slate-900">
                  {summary?.activeRulesCount ?? 0} / {summary?.totalRulesCount ?? 0}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: CUSTOMERS */}
      {tab === 'customers' && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-col md:flex-row md:items-center gap-2.5 justify-between">
            <div className="flex flex-wrap items-center gap-2 flex-1">
              <div className="relative flex-1 min-w-[200px] max-w-sm">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Search name, phone, email..."
                  className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-lg"
                />
              </div>
              <select
                value={segmentFilter}
                onChange={(e) => {
                  setSegmentFilter(e.target.value);
                  setPage(1);
                }}
                className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
              >
                {SEGMENTS.map((s) => (
                  <option key={s} value={s}>{s === 'All' ? 'All Segments' : s}</option>
                ))}
              </select>
              <select
                value={consentFilter}
                onChange={(e) => {
                  setConsentFilter(e.target.value as 'all' | 'granted' | 'declined');
                  setPage(1);
                }}
                className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
              >
                <option value="all">All Marketing Consent</option>
                <option value="granted">Marketing Opted In</option>
                <option value="declined">Opted Out / Declined</option>
              </select>
            </div>
            {canExport && (
              <button
                type="button"
                onClick={() => void handleExportCsv()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border border-slate-200 bg-white text-slate-800 rounded-lg hover:bg-slate-50"
              >
                <Download className="w-3.5 h-3.5" /> Export CSV
              </button>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 text-left">
                <tr>
                  <th className="py-2.5 px-3 font-medium">Customer</th>
                  <th className="py-2.5 px-3 font-medium">WhatsApp / Mobile</th>
                  <th className="py-2.5 px-3 font-medium">Segment</th>
                  <th className="py-2.5 px-3 font-medium text-right">Orders</th>
                  <th className="py-2.5 px-3 font-medium text-right">Spent</th>
                  <th className="py-2.5 px-3 font-medium text-right">Points</th>
                  <th className="py-2.5 px-3 font-medium">Consent</th>
                  <th className="py-2.5 px-3 font-medium text-right">Profile</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {customers.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-slate-500">
                      No customers recorded yet. Orders placed via QR checkout with a mobile number automatically appear here.
                    </td>
                  </tr>
                ) : (
                  customers.map((c) => (
                    <tr key={c.id} className="hover:bg-slate-50">
                      <td className="py-3 px-3">
                        <p className="font-semibold text-slate-900">{c.customerName}</p>
                        {c.email && <p className="text-[11px] text-slate-500 truncate">{c.email}</p>}
                      </td>
                      <td className="py-3 px-3 font-mono text-slate-700">{c.whatsappE164 || c.mobileE164}</td>
                      <td className="py-3 px-3">
                        <span className="font-semibold text-slate-700">{c.segment}</span>
                        <span className="text-slate-400"> · {c.tier}</span>
                      </td>
                      <td className="py-3 px-3 text-right font-mono">{c.totalOrders}</td>
                      <td className="py-3 px-3 text-right font-mono font-semibold">
                        {formatMoney(c.totalSpending, restaurant.currency)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono text-violet-700 font-semibold">{c.loyaltyPoints}</td>
                      <td className="py-3 px-3 text-[11px]">
                        <span className={c.transactionalConsent ? 'text-emerald-700 font-semibold' : 'text-slate-400'}>
                          TX: {c.transactionalConsent ? 'Yes' : 'No'}
                        </span>
                        <span className="text-slate-300 mx-1">·</span>
                        <span className={c.marketingConsent && !c.suppressed ? 'text-violet-700 font-semibold' : 'text-slate-400'}>
                          MKT: {c.suppressed ? 'Stopped' : c.marketingConsent ? 'Yes' : 'No'}
                        </span>
                      </td>
                      <td className="py-3 px-3 text-right">
                        <button
                          type="button"
                          onClick={() => void openCustomerProfile(c.id)}
                          className="text-violet-600 font-semibold hover:underline"
                        >
                          View
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {customerTotal > 20 && (
            <div className="flex items-center justify-between text-xs text-slate-600 pt-2">
              <span>
                Showing {(page - 1) * 20 + 1}–{Math.min(page * 20, customerTotal)} of {customerTotal}
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1 border border-slate-200 rounded disabled:opacity-40"
                >
                  Prev
                </button>
                <button
                  type="button"
                  disabled={page * 20 >= customerTotal}
                  onClick={() => setPage((p) => p + 1)}
                  className="px-3 py-1 border border-slate-200 rounded disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: LOYALTY PROGRAM */}
      {tab === 'loyalty' && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5 max-w-3xl">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-bold text-slate-900">Loyalty Rules</h2>
              <p className="text-xs text-slate-500">All point awards are idempotent and automatically reversed on cancelled/refunded orders.</p>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={loyalty.enabled}
                onChange={(e) => setLoyalty((prev) => ({ ...prev, enabled: e.target.checked }))}
                className="w-4 h-4 accent-violet-600"
              />
              Program Enabled
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
            <label className="space-y-1">
              <span className="font-semibold text-slate-700">Spend Unit ({restaurant.currency})</span>
              <input
                type="number"
                min={1}
                value={loyalty.spendUnitAmount}
                onChange={(e) => setLoyalty((p) => ({ ...p, spendUnitAmount: Number(e.target.value) || 100 }))}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="font-semibold text-slate-700">Points Earned Per Spend Unit</span>
              <input
                type="number"
                min={1}
                value={loyalty.pointsPerUnit}
                onChange={(e) => setLoyalty((p) => ({ ...p, pointsPerUnit: Number(e.target.value) || 1 }))}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="font-semibold text-slate-700">Points Unit For Redemption</span>
              <input
                type="number"
                min={1}
                value={loyalty.redeemPointsUnit}
                onChange={(e) => setLoyalty((p) => ({ ...p, redeemPointsUnit: Number(e.target.value) || 100 }))}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="font-semibold text-slate-700">Discount Per Redemption Unit ({restaurant.currency})</span>
              <input
                type="number"
                min={1}
                value={loyalty.redeemDiscountAmount}
                onChange={(e) => setLoyalty((p) => ({ ...p, redeemDiscountAmount: Number(e.target.value) || 20 }))}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="font-semibold text-slate-700">Minimum Redemption Points</span>
              <input
                type="number"
                min={1}
                value={loyalty.minRedeemPoints}
                onChange={(e) => setLoyalty((p) => ({ ...p, minRedeemPoints: Number(e.target.value) || 100 }))}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="font-semibold text-slate-700">Welcome Bonus Points (1st order)</span>
              <input
                type="number"
                min={0}
                value={loyalty.welcomeBonusPoints}
                onChange={(e) => setLoyalty((p) => ({ ...p, welcomeBonusPoints: Number(e.target.value) || 0 }))}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="font-semibold text-slate-700">Milestone Order Count (e.g. 5th order)</span>
              <input
                type="number"
                min={0}
                value={loyalty.milestoneOrderCount}
                onChange={(e) => setLoyalty((p) => ({ ...p, milestoneOrderCount: Number(e.target.value) || 0 }))}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="font-semibold text-slate-700">Milestone Bonus Points</span>
              <input
                type="number"
                min={0}
                value={loyalty.milestoneBonusPoints}
                onChange={(e) => setLoyalty((p) => ({ ...p, milestoneBonusPoints: Number(e.target.value) || 0 }))}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="font-semibold text-slate-700">Points Expiry (Days, 0 = never)</span>
              <input
                type="number"
                min={0}
                value={loyalty.pointsExpiryDays}
                onChange={(e) => setLoyalty((p) => ({ ...p, pointsExpiryDays: Number(e.target.value) || 0 }))}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono"
              />
            </label>
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs text-slate-600">
            Example: Every <span className="font-mono font-semibold">{formatMoney(loyalty.spendUnitAmount, restaurant.currency)}</span> spent earns{' '}
            <span className="font-mono font-semibold">{loyalty.pointsPerUnit} pts</span>.{' '}
            <span className="font-mono font-semibold">{loyalty.redeemPointsUnit} pts</span> ={' '}
            <span className="font-mono font-semibold">{formatMoney(loyalty.redeemDiscountAmount, restaurant.currency)}</span> discount.
          </div>

          {canEdit && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSaveLoyalty()}
              className="px-4 py-2.5 text-xs font-semibold bg-violet-600 text-white rounded-lg hover:bg-violet-700 disabled:opacity-50"
            >
              Save Loyalty Rules
            </button>
          )}
        </div>
      )}

      {/* TAB 4: COUPONS */}
      {tab === 'coupons' && (
        <div className="space-y-5">
          {canCreate && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <h2 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                <Plus className="w-4 h-4 text-violet-600" /> Create Coupon
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
                <input
                  value={newCoupon.code}
                  onChange={(e) => setNewCoupon((p) => ({ ...p, code: e.target.value.toUpperCase() }))}
                  placeholder="Code (e.g. WEEKEND20)"
                  className="px-3 py-2 border border-slate-200 rounded-lg font-mono uppercase"
                />
                <input
                  value={newCoupon.title}
                  onChange={(e) => setNewCoupon((p) => ({ ...p, title: e.target.value }))}
                  placeholder="Offer title"
                  className="px-3 py-2 border border-slate-200 rounded-lg"
                />
                <select
                  value={newCoupon.discountType}
                  onChange={(e) => setNewCoupon((p) => ({ ...p, discountType: e.target.value as 'percent' | 'flat' }))}
                  className="px-3 py-2 border border-slate-200 rounded-lg bg-white"
                >
                  <option value="percent">Percent (%)</option>
                  <option value="flat">Flat Amount</option>
                </select>
                <input
                  type="number"
                  value={newCoupon.discountValue}
                  onChange={(e) => setNewCoupon((p) => ({ ...p, discountValue: e.target.value }))}
                  placeholder="Value"
                  className="px-3 py-2 border border-slate-200 rounded-lg font-mono"
                />
                <input
                  type="number"
                  value={newCoupon.minOrderAmount}
                  onChange={(e) => setNewCoupon((p) => ({ ...p, minOrderAmount: e.target.value }))}
                  placeholder="Min order"
                  className="px-3 py-2 border border-slate-200 rounded-lg font-mono"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleCreateCoupon()}
                  className="px-3 py-2 font-semibold bg-violet-600 text-white rounded-lg hover:bg-violet-700 disabled:opacity-50"
                >
                  Add Coupon
                </button>
              </div>
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-xl p-5 overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 text-left">
                <tr>
                  <th className="py-2.5 px-3 font-medium">Code</th>
                  <th className="py-2.5 px-3 font-medium">Offer</th>
                  <th className="py-2.5 px-3 font-medium text-right">Discount</th>
                  <th className="py-2.5 px-3 font-medium text-right">Min Order</th>
                  <th className="py-2.5 px-3 font-medium text-right">Used</th>
                  <th className="py-2.5 px-3 font-medium">Status</th>
                  <th className="py-2.5 px-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {coupons.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-50">
                    <td className="py-3 px-3 font-mono font-bold text-slate-900">{c.code}</td>
                    <td className="py-3 px-3 text-slate-700">{c.title}</td>
                    <td className="py-3 px-3 text-right font-mono">
                      {c.discountType === 'percent' ? `${c.discountValue}%` : formatMoney(c.discountValue, restaurant.currency)}
                    </td>
                    <td className="py-3 px-3 text-right font-mono">
                      {formatMoney(c.minOrderAmount, restaurant.currency)}
                    </td>
                    <td className="py-3 px-3 text-right font-mono">{c.usedCount}</td>
                    <td className="py-3 px-3">
                      <span className={c.active ? 'text-emerald-700 font-semibold' : 'text-slate-400'}>
                        {c.active ? 'Active' : 'Paused'}
                      </span>
                    </td>
                    <td className="py-3 px-3 text-right space-x-2">
                      {canEdit && (
                        <button type="button" onClick={() => void handleToggleCoupon(c)} className="text-violet-600 font-semibold hover:underline">
                          {c.active ? 'Pause' : 'Enable'}
                        </button>
                      )}
                      {canDelete && (
                        <button type="button" onClick={() => void handleDeleteCoupon(c.id)} className="text-rose-600 hover:underline inline-flex items-center">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 5: CAMPAIGNS */}
      {tab === 'campaigns' && (
        <div className="space-y-5">
          {canCreate && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <h2 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-violet-600" /> New WhatsApp Marketing Campaign
              </h2>
              <p className="text-xs text-slate-500">
                Audience estimation automatically excludes customers without explicit marketing opt-in and everyone on the suppression list.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                <input
                  value={cmpName}
                  onChange={(e) => setCmpName(e.target.value)}
                  placeholder="Campaign name"
                  className="px-3 py-2 border border-slate-200 rounded-lg"
                />
                <select
                  value={cmpType}
                  onChange={(e) => setCmpType(e.target.value)}
                  className="px-3 py-2 border border-slate-200 rounded-lg bg-white"
                >
                  <option value="discount">Discount Campaign</option>
                  <option value="welcome">Welcome Offer</option>
                  <option value="new_menu">New Menu Launch</option>
                  <option value="festival">Festival Offer</option>
                  <option value="winback">Inactive Win-back</option>
                </select>
                <select
                  value={cmpTemplateId}
                  onChange={(e) => setCmpTemplateId(e.target.value)}
                  className="px-3 py-2 border border-slate-200 rounded-lg bg-white"
                >
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.templateName} ({t.category})
                    </option>
                  ))}
                </select>
                <select
                  value={cmpSegment}
                  onChange={(e) => setCmpSegment(e.target.value)}
                  className="px-3 py-2 border border-slate-200 rounded-lg bg-white"
                >
                  {SEGMENTS.map((s) => (
                    <option key={s} value={s}>{s === 'All' ? 'All Eligible Opt-In' : s}</option>
                  ))}
                </select>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <input
                  type="number"
                  value={cmpMinSpend}
                  onChange={(e) => setCmpMinSpend(e.target.value)}
                  placeholder="Min spend filter (optional)"
                  className="px-3 py-2 text-xs border border-slate-200 rounded-lg w-48 font-mono"
                />
                <button
                  type="button"
                  onClick={() => void handleEstimateAudience()}
                  className="px-3 py-2 text-xs font-semibold border border-slate-200 bg-white rounded-lg hover:bg-slate-50"
                >
                  Estimate Eligible Audience
                </button>
                {cmpEstimate !== null && (
                  <span className="text-xs font-semibold text-violet-700">
                    {cmpEstimate} eligible opted-in recipient{cmpEstimate === 1 ? '' : 's'}
                  </span>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleCreateCampaign()}
                  className="px-4 py-2 text-xs font-semibold bg-violet-600 text-white rounded-lg hover:bg-violet-700 ml-auto disabled:opacity-50"
                >
                  Create Draft Campaign
                </button>
              </div>
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-xl p-5 overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 text-left">
                <tr>
                  <th className="py-2.5 px-3 font-medium">Campaign</th>
                  <th className="py-2.5 px-3 font-medium">Status</th>
                  <th className="py-2.5 px-3 font-medium text-right">Audience</th>
                  <th className="py-2.5 px-3 font-medium text-right">Sent</th>
                  <th className="py-2.5 px-3 font-medium text-right">Delivered</th>
                  <th className="py-2.5 px-3 font-medium text-right">Failed</th>
                  <th className="py-2.5 px-3 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {campaigns.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-slate-500">
                      No campaigns created yet.
                    </td>
                  </tr>
                ) : (
                  campaigns.map((c) => (
                    <tr key={c.id} className="hover:bg-slate-50">
                      <td className="py-3 px-3">
                        <p className="font-semibold text-slate-900">{c.name}</p>
                        <p className="text-[11px] text-slate-500">{c.campaignType}</p>
                      </td>
                      <td className="py-3 px-3 font-semibold capitalize text-slate-700">{c.status}</td>
                      <td className="py-3 px-3 text-right font-mono">{c.estimatedAudience}</td>
                      <td className="py-3 px-3 text-right font-mono">{c.sentCount}</td>
                      <td className="py-3 px-3 text-right font-mono text-emerald-700">{c.deliveredCount}</td>
                      <td className="py-3 px-3 text-right font-mono text-rose-700">{c.failedCount}</td>
                      <td className="py-3 px-3 text-right">
                        {canApprove && c.status === 'draft' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleLaunchCampaign(c.id)}
                            className="px-2.5 py-1 bg-emerald-600 text-white rounded font-semibold hover:bg-emerald-700 disabled:opacity-50"
                          >
                            Launch
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 6: TEMPLATES & AUTOMATION RULES */}
      {tab === 'templates' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
              <MessageCircle className="w-4 h-4 text-emerald-600" /> WhatsApp Message Templates
            </h2>
            <div className="space-y-2.5">
              {templates.map((t) => (
                <div key={t.id} className="border border-slate-200 rounded-lg p-3 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-bold text-slate-900">{t.templateName}</span>
                    <span className="text-[11px] font-medium text-slate-500">
                      {t.category} · <strong className={t.approvalStatus === 'approved' ? 'text-emerald-700' : 'text-amber-700'}>{t.approvalStatus}</strong>
                    </span>
                  </div>
                  <p className="text-slate-600 leading-relaxed">{t.bodyPreview}</p>
                  {canEdit && (
                    <div className="flex gap-2 pt-1">
                      {(['approved', 'pending', 'rejected'] as const).map((st) => (
                        <button
                          key={st}
                          type="button"
                          onClick={() => void handleUpdateTemplateApproval(t, st)}
                          className={`px-2 py-0.5 rounded border text-[11px] capitalize ${
                            t.approvalStatus === st
                              ? 'border-violet-600 bg-violet-50 text-violet-700 font-semibold'
                              : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                          }`}
                        >
                          {st}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
              <Zap className="w-4 h-4 text-violet-600" /> Smart Automation Rules
            </h2>
            <p className="text-xs text-slate-500">All rules enforce frequency limits, duplicate prevention, and immediate opt-out verification before sending.</p>
            <div className="space-y-2.5">
              {rules.map((r) => (
                <div key={r.id} className="border border-slate-200 rounded-lg p-3 flex items-center justify-between gap-3 text-xs">
                  <div>
                    <p className="font-semibold text-slate-900">{r.title}</p>
                    <p className="text-[11px] text-slate-500">
                      Cooldown: {r.cooldownHours}h · Max {r.maxPerCustomerPer30d}/30d per customer
                    </p>
                  </div>
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => void handleToggleRule(r)}
                      className={`px-3 py-1.5 rounded-lg font-semibold ${
                        r.enabled ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                      }`}
                    >
                      {r.enabled ? 'Enabled' : 'Disabled'}
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB 7: META WHATSAPP CLOUD API SETTINGS */}
      {tab === 'settings' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-900 flex items-center gap-1.5">
                  <ShieldCheck className="w-5 h-5 text-emerald-600" /> Meta WhatsApp Business Cloud API
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Access tokens, app secrets, and webhook tokens are encrypted with AES-256-GCM on the server and never sent back to the browser.
                </p>
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 shrink-0 cursor-pointer">
                <input
                  type="checkbox"
                  checked={waForm.enabled}
                  onChange={(e) => setWaForm((p) => ({ ...p, enabled: e.target.checked }))}
                  className="w-4 h-4 accent-emerald-600"
                />
                API Enabled
              </label>
            </div>

            {waSettings && !waSettings.encryptionKeyPersistent && (
              <div className="text-xs bg-amber-50 border border-amber-200 text-amber-900 rounded-lg px-3.5 py-2.5">
                Add <span className="font-mono font-semibold">WHATSAPP_ENCRYPTION_KEY</span> to your server environment secrets so saved Meta credentials stay decryptable across server restarts.
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span className="font-semibold text-slate-700">Phone Number ID</span>
                <input
                  value={waForm.phoneNumberId}
                  onChange={(e) => setWaForm((p) => ({ ...p, phoneNumberId: e.target.value }))}
                  placeholder="e.g. 123456789012345"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-700">WhatsApp Business Account ID (WABA)</span>
                <input
                  value={waForm.wabaId}
                  onChange={(e) => setWaForm((p) => ({ ...p, wabaId: e.target.value }))}
                  placeholder="e.g. 987654321098765"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-700">Graph API Version</span>
                <input
                  value={waForm.graphApiVersion}
                  onChange={(e) => setWaForm((p) => ({ ...p, graphApiVersion: e.target.value }))}
                  placeholder="v22.0"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-700">
                  Access Token {waSettings?.hasAccessToken ? '(Saved — leave blank to keep)' : ''}
                </span>
                <input
                  type="password"
                  value={waForm.accessToken}
                  onChange={(e) => setWaForm((p) => ({ ...p, accessToken: e.target.value }))}
                  placeholder={waSettings?.hasAccessToken ? '••••••••••••' : 'Paste Meta permanent access token'}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-700">
                  Meta App Secret {waSettings?.hasAppSecret ? '(Saved — leave blank to keep)' : ''}
                </span>
                <input
                  type="password"
                  value={waForm.appSecret}
                  onChange={(e) => setWaForm((p) => ({ ...p, appSecret: e.target.value }))}
                  placeholder={waSettings?.hasAppSecret ? '••••••••••••' : 'Used to verify webhook signatures'}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-700">
                  Webhook Verify Token {waSettings?.hasWebhookVerifyToken ? '(Saved — leave blank to keep)' : ''}
                </span>
                <input
                  type="password"
                  value={waForm.webhookVerifyToken}
                  onChange={(e) => setWaForm((p) => ({ ...p, webhookVerifyToken: e.target.value }))}
                  placeholder={waSettings?.hasWebhookVerifyToken ? '••••••••••••' : 'Custom token for Meta webhook setup'}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono"
                />
              </label>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs space-y-1">
              <p className="font-semibold text-slate-700">Meta Webhook Callback URL</p>
              <p className="font-mono text-slate-900 break-all">{webhookUrl}</p>
              {waSettings?.lastHealthStatus && (
                <p className="text-[11px] text-slate-600 pt-1">
                  Last health check: <strong>{waSettings.lastHealthStatus}</strong>
                </p>
              )}
            </div>

            {canEditSettings && (
              <div className="flex flex-wrap gap-2.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSaveWaSettings()}
                  className="px-4 py-2 text-xs font-semibold bg-violet-600 text-white rounded-lg hover:bg-violet-700 disabled:opacity-50"
                >
                  Save Encrypted Credentials
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleTestConnection()}
                  className="px-4 py-2 text-xs font-semibold border border-slate-200 bg-white text-slate-800 rounded-lg hover:bg-slate-50 disabled:opacity-50"
                >
                  Test Connection
                </button>
              </div>
            )}

            <div className="border-t border-slate-100 pt-4 space-y-2">
              <p className="text-xs font-bold text-slate-900">Send Test Template Message</p>
              <div className="flex flex-wrap gap-2 text-xs">
                <input
                  value={testPhone}
                  onChange={(e) => setTestPhone(e.target.value)}
                  placeholder="+919876543210"
                  className="px-3 py-2 border border-slate-200 rounded-lg font-mono flex-1 min-w-[160px]"
                />
                <input
                  value={testTemplate}
                  onChange={(e) => setTestTemplate(e.target.value)}
                  placeholder="Template name"
                  className="px-3 py-2 border border-slate-200 rounded-lg font-mono flex-1 min-w-[140px]"
                />
                {canApprove && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSendTest()}
                    className="px-4 py-2 font-semibold bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 disabled:opacity-50"
                  >
                    Send Test
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h2 className="text-sm font-bold text-slate-900">Marketing Suppression List</h2>
            <p className="text-xs text-slate-500">STOP replies on WhatsApp are added automatically here and blocked from all campaigns.</p>
            {canEdit && (
              <div className="flex gap-2">
                <input
                  value={newSuppressPhone}
                  onChange={(e) => setNewSuppressPhone(e.target.value)}
                  placeholder="+919876543210"
                  className="flex-1 px-2.5 py-2 text-xs border border-slate-200 rounded-lg font-mono"
                />
                <button
                  type="button"
                  onClick={() => void handleAddSuppression()}
                  className="px-3 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg"
                >
                  Block
                </button>
              </div>
            )}
            <div className="space-y-2 max-h-80 overflow-y-auto">
              {suppression.length === 0 ? (
                <p className="text-xs text-slate-500 py-4 text-center">No suppressed numbers.</p>
              ) : (
                suppression.map((s) => (
                  <div key={s.id} className="flex items-center justify-between gap-2 text-xs border border-slate-100 rounded-lg px-3 py-2">
                    <div>
                      <p className="font-mono font-semibold text-slate-900">{s.whatsappE164}</p>
                      <p className="text-[11px] text-slate-500">{s.reason}</p>
                    </div>
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => void handleRemoveSuppression(s.whatsappE164)}
                        className="text-rose-600 font-semibold hover:underline"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 8: LOGS & CONSENT AUDIT */}
      {tab === 'logs' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 overflow-x-auto">
            <h2 className="text-sm font-bold text-slate-900">WhatsApp Delivery Logs</h2>
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 text-left">
                <tr>
                  <th className="py-2 px-2">To</th>
                  <th className="py-2 px-2">Template / Event</th>
                  <th className="py-2 px-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {messages.length === 0 ? (
                  <tr><td colSpan={3} className="py-6 text-center text-slate-500">No messages logged yet.</td></tr>
                ) : (
                  messages.map((m) => (
                    <tr key={m.id}>
                      <td className="py-2 px-2 font-mono">{m.toE164}</td>
                      <td className="py-2 px-2">
                        <p className="font-medium text-slate-900">{m.templateName || m.eventKey || m.direction}</p>
                        {m.errorSummary && <p className="text-[11px] text-rose-600 truncate max-w-[200px]">{m.errorSummary}</p>}
                      </td>
                      <td className="py-2 px-2 font-semibold capitalize">{m.status}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 overflow-x-auto">
            <h2 className="text-sm font-bold text-slate-900">Consent Audit Trail</h2>
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 text-left">
                <tr>
                  <th className="py-2 px-2">Phone</th>
                  <th className="py-2 px-2">Type</th>
                  <th className="py-2 px-2">Status</th>
                  <th className="py-2 px-2">Source</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {consents.length === 0 ? (
                  <tr><td colSpan={4} className="py-6 text-center text-slate-500">No consent records yet.</td></tr>
                ) : (
                  consents.map((c) => (
                    <tr key={c.id}>
                      <td className="py-2 px-2 font-mono">{c.phoneE164}</td>
                      <td className="py-2 px-2 capitalize">{c.consentType}</td>
                      <td className={`py-2 px-2 font-semibold capitalize ${c.status === 'granted' ? 'text-emerald-700' : 'text-rose-700'}`}>
                        {c.status}
                      </td>
                      <td className="py-2 px-2 text-slate-500">{c.consentSource} ({c.consentVersion})</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* CUSTOMER PROFILE MODAL */}
      {profileOpen && profileData && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 flex justify-end">
          <div className="bg-white w-full max-w-lg h-full overflow-y-auto p-6 space-y-5 shadow-2xl">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-lg font-bold text-slate-900">{profileData.customer.customerName}</h3>
                <p className="text-xs font-mono text-slate-500">
                  {profileData.customer.mobileE164}
                  {profileData.customer.email ? ` · ${profileData.customer.email}` : ''}
                </p>
              </div>
              <button type="button" onClick={() => setProfileOpen(false)} className="text-slate-400 hover:text-slate-800">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2.5 text-center text-xs">
              <div className="bg-slate-50 rounded-xl p-3">
                <p className="text-slate-500">Orders</p>
                <p className="text-lg font-bold font-mono text-slate-900">{profileData.customer.totalOrders}</p>
              </div>
              <div className="bg-slate-50 rounded-xl p-3">
                <p className="text-slate-500">Total Spent</p>
                <p className="text-lg font-bold font-mono text-slate-900">
                  {formatMoney(profileData.customer.totalSpending, restaurant.currency)}
                </p>
              </div>
              <div className="bg-violet-50 rounded-xl p-3">
                <p className="text-violet-700">Points</p>
                <p className="text-lg font-bold font-mono text-violet-800">{profileData.customer.loyaltyPoints}</p>
              </div>
            </div>

            {canEdit && (
              <div className="space-y-2 border-t border-slate-100 pt-4 text-xs">
                <p className="font-bold text-slate-900">Consent Preferences</p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleToggleConsent(profileData.customer.id, 'transactional', !profileData.customer.transactionalConsent)}
                    className={`px-3 py-1.5 rounded-lg border font-semibold ${
                      profileData.customer.transactionalConsent
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                        : 'border-slate-200 bg-white text-slate-600'
                    }`}
                  >
                    Order Updates: {profileData.customer.transactionalConsent ? 'Granted' : 'Off'}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleToggleConsent(profileData.customer.id, 'marketing', !profileData.customer.marketingConsent)}
                    className={`px-3 py-1.5 rounded-lg border font-semibold ${
                      profileData.customer.marketingConsent && !profileData.customer.suppressed
                        ? 'border-violet-300 bg-violet-50 text-violet-800'
                        : 'border-slate-200 bg-white text-slate-600'
                    }`}
                  >
                    Marketing: {profileData.customer.marketingConsent && !profileData.customer.suppressed ? 'Granted' : 'Opted Out'}
                  </button>
                </div>
              </div>
            )}

            {canEdit && (
              <div className="space-y-2 border-t border-slate-100 pt-4 text-xs">
                <p className="font-bold text-slate-900">Adjust Loyalty Points</p>
                <div className="flex gap-2">
                  <input
                    type="number"
                    value={adjustPoints}
                    onChange={(e) => setAdjustPoints(e.target.value)}
                    className="w-24 px-2.5 py-2 border border-slate-200 rounded-lg font-mono"
                  />
                  <input
                    value={adjustReason}
                    onChange={(e) => setAdjustReason(e.target.value)}
                    placeholder="Reason"
                    className="flex-1 px-2.5 py-2 border border-slate-200 rounded-lg"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleAdjustLoyalty()}
                    className="px-3 py-2 bg-violet-600 text-white rounded-lg font-semibold"
                  >
                    Apply
                  </button>
                </div>
              </div>
            )}

            {canEdit && (
              <div className="space-y-2 border-t border-slate-100 pt-4 text-xs">
                <p className="font-bold text-slate-900">Birthday &amp; Notes</p>
                <div className="grid grid-cols-3 gap-2">
                  <input
                    value={profileBirthday}
                    onChange={(e) => setProfileBirthday(e.target.value)}
                    placeholder="MM-DD"
                    maxLength={5}
                    className="px-2.5 py-2 border border-slate-200 rounded-lg font-mono"
                  />
                  <input
                    value={profileNotes}
                    onChange={(e) => setProfileNotes(e.target.value)}
                    placeholder="VIP preference or note"
                    className="col-span-2 px-2.5 py-2 border border-slate-200 rounded-lg"
                  />
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSaveProfileFields()}
                  className="px-3 py-1.5 border border-slate-200 bg-white text-slate-800 rounded-lg font-semibold hover:bg-slate-50"
                >
                  Save Profile Details
                </button>
              </div>
            )}

            {profileData.customer.favoriteItems.length > 0 && (
              <div className="space-y-1.5 border-t border-slate-100 pt-4 text-xs">
                <p className="font-bold text-slate-900">Favorite Items</p>
                <div className="flex flex-wrap gap-1.5">
                  {profileData.customer.favoriteItems.slice(0, 6).map((f) => (
                    <span key={f.name} className="px-2 py-1 bg-slate-100 rounded text-slate-700">
                      {f.name} ({f.count})
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-2 border-t border-slate-100 pt-4 text-xs">
              <p className="font-bold text-slate-900">Order History</p>
              {profileData.orderHistory.length === 0 ? (
                <p className="text-slate-500">No orders linked yet.</p>
              ) : (
                profileData.orderHistory.map((o) => (
                  <div key={o.id} className="flex justify-between py-1.5 border-b border-slate-100">
                    <span className="font-mono font-semibold text-slate-900">{o.orderNumber}</span>
                    <span className="text-slate-500 capitalize">{o.orderStatus.replace(/_/g, ' ')}</span>
                    <span className="font-mono">{formatMoney(o.totalAmount, restaurant.currency)}</span>
                  </div>
                ))
              )}
            </div>

            <div className="space-y-2 border-t border-slate-100 pt-4 text-xs">
              <p className="font-bold text-slate-900">Loyalty Ledger</p>
              {profileData.loyaltyLedger.length === 0 ? (
                <p className="text-slate-500">No loyalty transactions yet.</p>
              ) : (
                profileData.loyaltyLedger.map((l) => (
                  <div key={l.id} className="flex justify-between gap-2 py-1.5 border-b border-slate-100">
                    <span className="text-slate-700">{l.summary}</span>
                    <span className={`font-mono font-semibold ${l.pointsDelta >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                      {l.pointsDelta >= 0 ? `+${l.pointsDelta}` : l.pointsDelta}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
