import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Bike,
  CheckCircle2,
  Clock,
  CreditCard,
  MapPin,
  Plus,
  QrCode,
  ShoppingBag,
  Trash2,
  UtensilsCrossed,
} from 'lucide-react';
import type {
  Branch,
  CurrencyCode,
  FulfillmentSettings,
  OrderRecord,
  OrderType,
  PaymentMethodKey,
  SavedAddress,
} from '../types.ts';
import {
  DELIVERY_WORKFLOW_STAGES,
  TAKEAWAY_WORKFLOW_STAGES,
  getDeliveryStageIndex,
  getEnabledPaymentMethodsForType,
  getTakeawayStageIndex,
  type DeliveryQuoteResult,
} from '../lib/fulfillment.ts';
import { formatMoney } from '../lib/format.ts';
import { DeliveryMapPicker } from './DeliveryMapPicker.tsx';

/* ---------------- Order Type Selector ---------------- */
interface OrderTypeSelectorProps {
  value: OrderType;
  deliveryEnabled: boolean;
  takeawayEnabled: boolean;
  onChange: (next: OrderType) => void;
}

export const OrderTypeSelector: React.FC<OrderTypeSelectorProps> = ({
  value,
  deliveryEnabled,
  takeawayEnabled,
  onChange,
}) => {
  const options: {
    type: OrderType;
    label: string;
    subtitle: string;
    icon: React.ReactNode;
    enabled: boolean;
    activeClass: string;
  }[] = [
    {
      type: 'dine_in',
      label: 'Dine-In',
      subtitle: 'Table service',
      icon: <UtensilsCrossed className="h-4 w-4" />,
      enabled: true,
      activeClass: 'border-slate-900 bg-slate-900 text-white shadow-sm',
    },
    {
      type: 'delivery',
      label: 'Delivery',
      subtitle: deliveryEnabled ? 'To your door' : 'Unavailable',
      icon: <Bike className="h-4 w-4" />,
      enabled: deliveryEnabled,
      activeClass: 'border-sky-600 bg-sky-600 text-white shadow-sm',
    },
    {
      type: 'takeaway',
      label: 'Takeaway',
      subtitle: takeawayEnabled ? 'Quick pickup' : 'Unavailable',
      icon: <ShoppingBag className="h-4 w-4" />,
      enabled: takeawayEnabled,
      activeClass: 'border-emerald-600 bg-emerald-600 text-white shadow-sm',
    },
  ];

  return (
    <div className="grid grid-cols-3 gap-2">
      {options.map((opt) => {
        const active = value === opt.type;
        return (
          <button
            key={opt.type}
            type="button"
            disabled={!opt.enabled}
            onClick={() => onChange(opt.type)}
            className={`min-h-[64px] flex flex-col items-center justify-center rounded-xl border px-2 py-2.5 text-center transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-slate-900 ${
              active
                ? opt.activeClass
                : opt.enabled
                  ? 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                  : 'border-slate-100 bg-slate-50 text-slate-300 cursor-not-allowed'
            }`}
          >
            {opt.icon}
            <span className="mt-1 text-[11px] sm:text-xs font-bold leading-tight">{opt.label}</span>
            <span className={`text-[10px] leading-tight truncate max-w-full ${active ? 'text-white/80' : 'text-slate-400'}`}>
              {opt.subtitle}
            </span>
          </button>
        );
      })}
    </div>
  );
};

/* ---------------- Delivery Details Panel ---------------- */
interface DeliveryDetailsPanelProps {
  currency: CurrencyCode;
  branches: Branch[];
  selectedBranchId: string;
  onSelectBranch: (id: string) => void;
  savedAddresses: SavedAddress[];
  onSaveAddress: (addr: SavedAddress) => void;
  onDeleteAddress: (id: string) => void;
  address: string;
  onChangeAddress: (val: string) => void;
  landmark: string;
  onChangeLandmark: (val: string) => void;
  instructions: string;
  onChangeInstructions: (val: string) => void;
  lat?: number;
  lng?: number;
  onSelectLocation: (lat: number, lng: number) => void;
  quote: DeliveryQuoteResult;
  branchLat: number;
  branchLng: number;
  branchName: string;
}

export const DeliveryDetailsPanel: React.FC<DeliveryDetailsPanelProps> = ({
  currency,
  branches,
  selectedBranchId,
  onSelectBranch,
  savedAddresses,
  onSaveAddress,
  onDeleteAddress,
  address,
  onChangeAddress,
  landmark,
  onChangeLandmark,
  instructions,
  onChangeInstructions,
  lat,
  lng,
  onSelectLocation,
  quote,
  branchLat,
  branchLng,
  branchName,
}) => {
  const [label, setLabel] = useState<'Home' | 'Work' | 'Other'>('Home');

  const handleSaveCurrent = () => {
    if (address.trim().length < 5) return;
    onSaveAddress({
      id: `addr-${Date.now()}`,
      label,
      addressLine: address.trim(),
      landmark: landmark.trim() || undefined,
      instructions: instructions.trim() || undefined,
      lat,
      lng,
    });
  };

  const handleApplySaved = (saved: SavedAddress) => {
    onChangeAddress(saved.addressLine);
    onChangeLandmark(saved.landmark || '');
    onChangeInstructions(saved.instructions || '');
    if (typeof saved.lat === 'number' && typeof saved.lng === 'number') {
      onSelectLocation(saved.lat, saved.lng);
    }
  };

  return (
    <div className="space-y-3 rounded-2xl border border-sky-200 bg-sky-50/40 p-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-bold text-sky-900">
          <Bike className="h-4 w-4 text-sky-600" />
          <span>Delivery Details</span>
        </div>
        <span className="rounded bg-white px-2 py-0.5 text-[10px] font-bold text-sky-700 border border-sky-200">
          ETA ~{quote.estimatedDeliveryMinutes} mins
        </span>
      </div>

      {branches.length > 1 && (
        <label className="block text-[11px] font-semibold text-slate-600">
          Delivering Branch
          <select
            value={selectedBranchId}
            onChange={(e) => onSelectBranch(e.target.value)}
            className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-800"
          >
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} ({b.city})
              </option>
            ))}
          </select>
        </label>
      )}

      {savedAddresses.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Saved Addresses</p>
          <div className="flex flex-wrap gap-1.5">
            {savedAddresses.map((s) => (
              <div
                key={s.id}
                className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-white px-2 py-1 text-[11px]"
              >
                <button
                  type="button"
                  onClick={() => handleApplySaved(s)}
                  className="font-semibold text-slate-800 hover:text-sky-700"
                >
                  <MapPin className="mr-1 inline h-3 w-3 text-sky-600" />
                  {s.label}: {s.addressLine.slice(0, 22)}
                  {s.addressLine.length > 22 ? '…' : ''}
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteAddress(s.id)}
                  className="text-slate-400 hover:text-red-600"
                  title="Delete saved address"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-2">
        <label className="block text-[11px] font-semibold text-slate-600">
          Full Delivery Address *
          <textarea
            rows={2}
            value={address}
            onChange={(e) => onChangeAddress(e.target.value)}
            placeholder="Building, flat/villa number, street, area"
            className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900"
          />
        </label>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <input
            type="text"
            value={landmark}
            onChange={(e) => onChangeLandmark(e.target.value)}
            placeholder="Landmark (optional)"
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900"
          />
          <input
            type="text"
            value={instructions}
            onChange={(e) => onChangeInstructions(e.target.value)}
            placeholder="Delivery instructions (e.g. ring bell)"
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={label}
            onChange={(e) => setLabel(e.target.value as 'Home' | 'Work' | 'Other')}
            className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700"
          >
            <option value="Home">Home</option>
            <option value="Work">Work</option>
            <option value="Other">Other</option>
          </select>
          <button
            type="button"
            onClick={handleSaveCurrent}
            disabled={address.trim().length < 5}
            className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-sky-700 hover:bg-sky-50 disabled:opacity-50"
          >
            <Plus className="h-3 w-3" />
            Save address
          </button>
        </div>
      </div>

      <DeliveryMapPicker
        branchName={branchName}
        branchLat={branchLat}
        branchLng={branchLng}
        deliveryRadiusKm={quote.radiusKm}
        selectedLat={lat}
        selectedLng={lng}
        onSelectLocation={onSelectLocation}
      />

      {/* Quote & Threshold Status */}
      <div
        className={`rounded-xl border px-3 py-2 text-xs ${
          quote.deliverable
            ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
            : 'border-amber-200 bg-amber-50 text-amber-800'
        }`}
      >
        {quote.deliverable ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold">
              {quote.freeDeliveryWaived
                ? 'Free delivery unlocked!'
                : `Delivery fee: ${formatMoney(quote.deliveryCharge, currency)}`}
            </span>
            {!quote.freeDeliveryWaived && quote.amountToFreeDelivery > 0 && (
              <span className="text-[11px]">
                Add {formatMoney(quote.amountToFreeDelivery, currency)} for free delivery
              </span>
            )}
          </div>
        ) : (
          <p className="font-semibold">{quote.reason}</p>
        )}
      </div>
    </div>
  );
};

/* ---------------- Takeaway Details Panel ---------------- */
interface TakeawayDetailsPanelProps {
  branches: Branch[];
  selectedBranchId: string;
  onSelectBranch: (id: string) => void;
  pickupType: 'asap' | 'scheduled';
  onChangePickupType: (val: 'asap' | 'scheduled') => void;
  pickupSlot: string;
  onChangePickupSlot: (val: string) => void;
  pickupSlots: string[];
  prepMinutes: number;
  instructions: string;
  onChangeInstructions: (val: string) => void;
}

export const TakeawayDetailsPanel: React.FC<TakeawayDetailsPanelProps> = ({
  branches,
  selectedBranchId,
  onSelectBranch,
  pickupType,
  onChangePickupType,
  pickupSlot,
  onChangePickupSlot,
  pickupSlots,
  prepMinutes,
  instructions,
  onChangeInstructions,
}) => {
  return (
    <div className="space-y-3 rounded-2xl border border-emerald-200 bg-emerald-50/40 p-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-900">
          <ShoppingBag className="h-4 w-4 text-emerald-600" />
          <span>Takeaway / Pickup Details</span>
        </div>
        <span className="rounded bg-white px-2 py-0.5 text-[10px] font-bold text-emerald-700 border border-emerald-200">
          Ready in ~{prepMinutes} mins
        </span>
      </div>

      {branches.length > 0 && (
        <label className="block text-[11px] font-semibold text-slate-600">
          Pickup Branch
          <select
            value={selectedBranchId}
            onChange={(e) => onSelectBranch(e.target.value)}
            className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-800"
          >
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} — {b.city}
              </option>
            ))}
          </select>
        </label>
      )}

      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => onChangePickupType('asap')}
          className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition ${
            pickupType === 'asap'
              ? 'border-emerald-600 bg-emerald-600 text-white'
              : 'border-slate-200 bg-white text-slate-700'
          }`}
        >
          <Clock className="h-3.5 w-3.5" />
          ASAP (~{prepMinutes}m)
        </button>
        <button
          type="button"
          onClick={() => onChangePickupType('scheduled')}
          className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition ${
            pickupType === 'scheduled'
              ? 'border-emerald-600 bg-emerald-600 text-white'
              : 'border-slate-200 bg-white text-slate-700'
          }`}
        >
          <Clock className="h-3.5 w-3.5" />
          Schedule Slot
        </button>
      </div>

      {pickupType === 'scheduled' && (
        <label className="block text-[11px] font-semibold text-slate-600">
          Select Pickup Time Slot
          <select
            value={pickupSlot}
            onChange={(e) => onChangePickupSlot(e.target.value)}
            className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-800"
          >
            {pickupSlots.map((slot) => (
              <option key={slot} value={slot}>
                {slot}
              </option>
            ))}
          </select>
        </label>
      )}

      <input
        type="text"
        value={instructions}
        onChange={(e) => onChangeInstructions(e.target.value)}
        placeholder="Pickup instructions (e.g. extra napkins, curbside)"
        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900"
      />
      <p className="text-[11px] text-emerald-800">
        A 6-digit pickup PIN & QR code will be generated immediately when you confirm.
      </p>
    </div>
  );
};

/* ---------------- Payment Method Selector ---------------- */
interface PaymentMethodSelectorProps {
  settings: FulfillmentSettings;
  orderType: OrderType;
  selected: PaymentMethodKey;
  onSelect: (method: PaymentMethodKey) => void;
}

export const PaymentMethodSelector: React.FC<PaymentMethodSelectorProps> = ({
  settings,
  orderType,
  selected,
  onSelect,
}) => {
  const methods = getEnabledPaymentMethodsForType(settings, orderType);
  if (methods.length === 0) return null;

  return (
    <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
      <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-700">
        <CreditCard className="h-3.5 w-3.5 text-slate-600" />
        <span>Payment Method</span>
      </div>
      <div className="grid grid-cols-1 min-[380px]:grid-cols-2 sm:grid-cols-3 gap-1.5">
        {methods.map((pm) => {
          const active = selected === pm.key;
          return (
            <button
              key={pm.key}
              type="button"
              onClick={() => onSelect(pm.key)}
              className={`rounded-lg border px-2.5 py-2 text-left text-[11px] font-semibold transition ${
                active
                  ? 'border-slate-900 bg-slate-900 text-white'
                  : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
              }`}
            >
              <span className="block truncate">{pm.shortLabel}</span>
              <span className={`block text-[9px] font-normal ${active ? 'text-white/75' : 'text-slate-400'}`}>
                {pm.isCashOnFulfillment ? 'Pay later' : pm.group === 'gcc' ? 'GCC gateway' : 'Instant'}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
};

/* ---------------- Takeaway Pickup QR + PIN Card ---------------- */
export const PickupQrCard: React.FC<{ order: OrderRecord }> = ({ order }) => {
  const [qrUrl, setQrUrl] = useState('');

  useEffect(() => {
    const payload = order.pickupQrPayload || `DINEFLOW-PICKUP|${order.id}|${order.orderNumber}|${order.pickupPin || ''}`;
    let active = true;
    void QRCode.toDataURL(payload, { width: 180, margin: 1 })
      .then((url) => {
        if (active) setQrUrl(url);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [order.id, order.orderNumber, order.pickupPin, order.pickupQrPayload]);

  if (order.orderType !== 'takeaway' || !order.pickupPin) return null;

  return (
    <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-4 text-center space-y-2.5">
      <div className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-800">
        <QrCode className="h-4 w-4" />
        <span>Show QR or PIN at Pickup Counter</span>
      </div>
      {qrUrl && (
        <div className="mx-auto w-full max-w-[152px] aspect-square rounded-xl border border-emerald-200 bg-white p-2 shadow-sm">
          <img src={qrUrl} alt={`Pickup QR for ${order.orderNumber}`} className="h-full w-full object-contain" />
        </div>
      )}
      <div>
        <p className="text-[10px] font-bold uppercase tracking-widest text-emerald-700">6-Digit Pickup PIN</p>
        <p className="font-mono text-2xl font-black tracking-[0.25em] text-emerald-950">{order.pickupPin}</p>
      </div>
      {order.pickupSlot && (
        <p className="text-[11px] font-semibold text-emerald-800">
          Pickup Window: {order.pickupSlot}
        </p>
      )}
      {order.pickupVerifiedAt && (
        <div className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white">
          <CheckCircle2 className="h-3.5 w-3.5" />
          Verified & Handed Over
        </div>
      )}
    </div>
  );
};

/* ---------------- Live Workflow Tracker for Delivery & Takeaway ---------------- */
export const FulfillmentWorkflowTracker: React.FC<{ order: OrderRecord }> = ({ order }) => {
  if (order.orderType === 'delivery') {
    const idx = getDeliveryStageIndex(order);
    return (
      <div className="rounded-xl border border-sky-200 bg-sky-50/50 p-3 space-y-2">
        <div className="flex items-center justify-between text-xs font-bold text-sky-900">
          <span>Delivery Status</span>
          <span>{DELIVERY_WORKFLOW_STAGES[idx]?.label || 'New'}</span>
        </div>
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
          {DELIVERY_WORKFLOW_STAGES.map((stage, i) => (
            <div key={stage.key} className="space-y-1 min-w-0">
              <div className={`h-1.5 rounded-full ${i <= idx ? 'bg-sky-600' : 'bg-sky-100'}`} />
              <p className={`text-[10px] font-semibold leading-tight text-center ${i <= idx ? 'text-sky-900' : 'text-slate-400'}`}>
                {stage.label}
              </p>
            </div>
          ))}
        </div>
        {order.assignedDriver && (
          <p className="text-[11px] font-semibold text-slate-700">
            Rider: {order.assignedDriver}
            {order.deliveryDriverPhone ? ` · ${order.deliveryDriverPhone}` : ''}
          </p>
        )}
      </div>
    );
  }

  if (order.orderType === 'takeaway') {
    const idx = getTakeawayStageIndex(order);
    return (
      <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2 text-xs font-bold text-emerald-900">
          <span>Pickup Status</span>
          <span className="truncate">{TAKEAWAY_WORKFLOW_STAGES[idx]?.label || 'New'}</span>
        </div>
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
          {TAKEAWAY_WORKFLOW_STAGES.map((stage, i) => (
            <div key={stage.key} className="space-y-1 min-w-0">
              <div className={`h-1.5 rounded-full ${i <= idx ? 'bg-emerald-600' : 'bg-emerald-100'}`} />
              <p className={`text-[10px] font-semibold leading-tight text-center ${i <= idx ? 'text-emerald-900' : 'text-slate-400'}`}>
                {stage.label}
              </p>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return null;
};
