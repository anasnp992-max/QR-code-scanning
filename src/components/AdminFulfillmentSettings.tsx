import React, { useEffect, useState } from 'react';
import {
  Bike,
  Building2,
  Check,
  Clock,
  CreditCard,
  Plus,
  Save,
  ShoppingBag,
  Trash2,
} from 'lucide-react';
import type { Branch, BranchFulfillmentConfig, FulfillmentSettings, PaymentMethodKey } from '../types.ts';
import { DEFAULT_BRANCH_COORDS, DEFAULT_FULFILLMENT_SETTINGS, PAYMENT_METHOD_CATALOG } from '../lib/fulfillment.ts';

interface AdminFulfillmentSettingsProps {
  restaurantId: string;
  currency: string;
  branches: Branch[];
  settings: FulfillmentSettings;
  onSaveSettings: (next: FulfillmentSettings) => Promise<void>;
}

export const AdminFulfillmentSettings: React.FC<AdminFulfillmentSettingsProps> = ({
  currency,
  branches,
  settings,
  onSaveSettings,
}) => {
  const [draft, setDraft] = useState<FulfillmentSettings>(settings || DEFAULT_FULFILLMENT_SETTINGS);
  const [newSlot, setNewSlot] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    setDraft(settings || DEFAULT_FULFILLMENT_SETTINGS);
  }, [settings]);

  const updateBranchOverride = (branchId: string, patch: Partial<BranchFulfillmentConfig>) => {
    setDraft((prev) => ({
      ...prev,
      branchOverrides: {
        ...prev.branchOverrides,
        [branchId]: {
          ...(prev.branchOverrides[branchId] || {}),
          ...patch,
        },
      },
    }));
  };

  const togglePaymentMethod = (key: PaymentMethodKey) => {
    setDraft((prev) => ({
      ...prev,
      paymentMethods: {
        ...prev.paymentMethods,
        [key]: !prev.paymentMethods[key],
      },
    }));
  };

  const handleAddSlot = () => {
    const clean = newSlot.trim();
    if (!clean || draft.pickupTimeSlots.includes(clean)) return;
    setDraft((prev) => ({
      ...prev,
      pickupTimeSlots: [...prev.pickupTimeSlots, clean],
    }));
    setNewSlot('');
  };

  const handleRemoveSlot = (slot: string) => {
    if (draft.pickupTimeSlots.length <= 1) return;
    setDraft((prev) => ({
      ...prev,
      pickupTimeSlots: prev.pickupTimeSlots.filter((s) => s !== slot),
    }));
  };

  const handleSave = async () => {
    setSaving(true);
    setSavedMsg('');
    setErrorMsg('');
    try {
      await onSaveSettings(draft);
      setSavedMsg('Delivery & Takeaway configuration saved.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save fulfillment settings.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header & Save */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4">
        <div>
          <h3 className="text-base font-bold text-slate-900">Delivery & Takeaway Configuration</h3>
          <p className="text-xs text-slate-500">
            Configure order channel availability, fees, radius, pickup time slots, branch overrides, and payment gateways.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={saving}
          className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
        >
          <Save className="h-3.5 w-3.5" />
          {saving ? 'Saving…' : 'Save Settings'}
        </button>
      </div>

      {savedMsg && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800">
          <Check className="h-4 w-4" />
          {savedMsg}
        </div>
      )}
      {errorMsg && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
          {errorMsg}
        </div>
      )}

      {/* Channel Toggles & Core Pricing */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Bike className="h-4 w-4 text-sky-600" />
              <h4 className="text-sm font-bold text-slate-900">Delivery Module</h4>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-700">
              <input
                type="checkbox"
                checked={draft.deliveryEnabled}
                onChange={(e) => setDraft((p) => ({ ...p, deliveryEnabled: e.target.checked }))}
                className="h-4 w-4 rounded border-slate-300 accent-sky-600"
              />
              {draft.deliveryEnabled ? 'Enabled' : 'Disabled'}
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="text-xs font-medium text-slate-600">
              Delivery Charge ({currency})
              <input
                type="number"
                min={0}
                value={draft.deliveryCharge}
                onChange={(e) => setDraft((p) => ({ ...p, deliveryCharge: Math.max(0, Number(e.target.value) || 0) }))}
                className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm font-semibold text-slate-900"
              />
            </label>
            <label className="text-xs font-medium text-slate-600">
              Free Delivery Over ({currency})
              <input
                type="number"
                min={0}
                value={draft.freeDeliveryThreshold}
                onChange={(e) =>
                  setDraft((p) => ({ ...p, freeDeliveryThreshold: Math.max(0, Number(e.target.value) || 0) }))
                }
                className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm font-semibold text-slate-900"
              />
            </label>
            <label className="text-xs font-medium text-slate-600">
              Delivery Radius (km)
              <input
                type="number"
                min={0.5}
                step={0.5}
                value={draft.deliveryRadiusKm}
                onChange={(e) =>
                  setDraft((p) => ({ ...p, deliveryRadiusKm: Math.max(0.5, Number(e.target.value) || 1) }))
                }
                className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm font-semibold text-slate-900"
              />
            </label>
            <label className="text-xs font-medium text-slate-600">
              Minimum Order ({currency})
              <input
                type="number"
                min={0}
                value={draft.minDeliveryOrderAmount}
                onChange={(e) =>
                  setDraft((p) => ({ ...p, minDeliveryOrderAmount: Math.max(0, Number(e.target.value) || 0) }))
                }
                className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm font-semibold text-slate-900"
              />
            </label>
            <label className="col-span-2 text-xs font-medium text-slate-600">
              Estimated Delivery Time (minutes)
              <input
                type="number"
                min={5}
                max={240}
                value={draft.estimatedDeliveryMinutes}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    estimatedDeliveryMinutes: Math.max(5, Math.min(240, Number(e.target.value) || 35)),
                  }))
                }
                className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm font-semibold text-slate-900"
              />
            </label>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ShoppingBag className="h-4 w-4 text-emerald-600" />
              <h4 className="text-sm font-bold text-slate-900">Takeaway / Pickup Module</h4>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-700">
              <input
                type="checkbox"
                checked={draft.takeawayEnabled}
                onChange={(e) => setDraft((p) => ({ ...p, takeawayEnabled: e.target.checked }))}
                className="h-4 w-4 rounded border-slate-300 accent-emerald-600"
              />
              {draft.takeawayEnabled ? 'Enabled' : 'Disabled'}
            </label>
          </div>

          <label className="block text-xs font-medium text-slate-600">
            Default Pickup Preparation Time (minutes)
            <input
              type="number"
              min={5}
              max={180}
              value={draft.pickupPrepMinutes}
              onChange={(e) =>
                setDraft((p) => ({
                  ...p,
                  pickupPrepMinutes: Math.max(5, Math.min(180, Number(e.target.value) || 20)),
                }))
              }
              className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm font-semibold text-slate-900"
            />
          </label>

          <div className="space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
              <Clock className="h-3.5 w-3.5 text-emerald-600" />
              <span>Pickup Time Slots</span>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                placeholder="e.g. 22:00 – 22:30"
                value={newSlot}
                onChange={(e) => setNewSlot(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddSlot();
                  }
                }}
                className="flex-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-800"
              />
              <button
                type="button"
                onClick={handleAddSlot}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                <Plus className="h-3.5 w-3.5" />
                Add
              </button>
            </div>
            <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto pt-1">
              {draft.pickupTimeSlots.map((slot) => (
                <span
                  key={slot}
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-800"
                >
                  {slot}
                  <button
                    type="button"
                    onClick={() => handleRemoveSlot(slot)}
                    className="text-emerald-600 hover:text-red-600"
                    title="Remove slot"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Payment Method Configuration */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex items-center gap-2">
          <CreditCard className="h-4 w-4 text-slate-700" />
          <h4 className="text-sm font-bold text-slate-900">Payment Methods & GCC Gateways</h4>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {PAYMENT_METHOD_CATALOG.map((pm) => {
            const enabled = Boolean(draft.paymentMethods[pm.key]);
            return (
              <label
                key={pm.key}
                className={`flex cursor-pointer items-center justify-between rounded-xl border px-3 py-2 text-xs transition ${
                  enabled
                    ? 'border-slate-900 bg-slate-50 text-slate-900'
                    : 'border-slate-200 bg-white text-slate-500'
                }`}
              >
                <div>
                  <p className="font-semibold">{pm.label}</p>
                  <p className="text-[10px] uppercase tracking-wider text-slate-400">
                    {pm.group === 'gcc' ? 'GCC Gateway · ' : ''}
                    {pm.orderTypes.join(', ').replaceAll('_', ' ')}
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={() => togglePaymentMethod(pm.key)}
                  className="h-4 w-4 accent-slate-900"
                />
              </label>
            );
          })}
        </div>
      </div>

      {/* Branch-wise Overrides */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex items-center gap-2">
          <Building2 className="h-4 w-4 text-slate-700" />
          <h4 className="text-sm font-bold text-slate-900">Branch-wise Delivery & Takeaway Availability</h4>
        </div>
        <div className="space-y-3">
          {branches.length === 0 ? (
            <p className="text-xs text-slate-500">No branches configured yet.</p>
          ) : (
            branches.map((branch) => {
              const ov = draft.branchOverrides[branch.id] || {};
              const fallbackCoord = DEFAULT_BRANCH_COORDS[branch.id] || { lat: 19.0607, lng: 72.8362 };
              return (
                <div key={branch.id} className="rounded-xl border border-slate-200 bg-slate-50/60 p-3 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-bold text-slate-900">{branch.name}</p>
                      <p className="text-[11px] text-slate-500">{branch.address || branch.city}</p>
                    </div>
                    <div className="flex items-center gap-4 text-xs font-semibold">
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-sky-700">
                        <input
                          type="checkbox"
                          checked={ov.deliveryEnabled ?? draft.deliveryEnabled}
                          onChange={(e) => updateBranchOverride(branch.id, { deliveryEnabled: e.target.checked })}
                          className="accent-sky-600"
                        />
                        Delivery
                      </label>
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-emerald-700">
                        <input
                          type="checkbox"
                          checked={ov.takeawayEnabled ?? draft.takeawayEnabled}
                          onChange={(e) => updateBranchOverride(branch.id, { takeawayEnabled: e.target.checked })}
                          className="accent-emerald-600"
                        />
                        Takeaway
                      </label>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 min-[420px]:grid-cols-2 sm:grid-cols-4 gap-2">
                    <label className="text-[10px] font-semibold text-slate-500">
                      Radius (km)
                      <input
                        type="number"
                        min={0.5}
                        step={0.5}
                        value={ov.deliveryRadiusKm ?? draft.deliveryRadiusKm}
                        onChange={(e) =>
                          updateBranchOverride(branch.id, { deliveryRadiusKm: Math.max(0.5, Number(e.target.value) || 1) })
                        }
                        className="mt-0.5 w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-semibold text-slate-800"
                      />
                    </label>
                    <label className="text-[10px] font-semibold text-slate-500">
                      Delivery Fee ({currency})
                      <input
                        type="number"
                        min={0}
                        value={ov.deliveryCharge ?? draft.deliveryCharge}
                        onChange={(e) =>
                          updateBranchOverride(branch.id, { deliveryCharge: Math.max(0, Number(e.target.value) || 0) })
                        }
                        className="mt-0.5 w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-semibold text-slate-800"
                      />
                    </label>
                    <label className="text-[10px] font-semibold text-slate-500">
                      Branch Lat
                      <input
                        type="number"
                        step="0.0001"
                        value={ov.lat ?? branch.lat ?? fallbackCoord.lat}
                        onChange={(e) => updateBranchOverride(branch.id, { lat: Number(e.target.value) })}
                        className="mt-0.5 w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-semibold text-slate-800"
                      />
                    </label>
                    <label className="text-[10px] font-semibold text-slate-500">
                      Branch Lng
                      <input
                        type="number"
                        step="0.0001"
                        value={ov.lng ?? branch.lng ?? fallbackCoord.lng}
                        onChange={(e) => updateBranchOverride(branch.id, { lng: Number(e.target.value) })}
                        className="mt-0.5 w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-semibold text-slate-800"
                      />
                    </label>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
