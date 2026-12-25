import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  BookOpen,
  Check,
  Database,
  Download,
  FileJson,
  FileSpreadsheet,
  FileText,
  History,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { Branch, Restaurant } from '../types.ts';
import {
  ALL_CLIENT_BACKUP_MODULES,
  BACKUP_MODULE_LABELS,
  downloadBackupSummaryPdf,
  formatBytes,
  triggerBlobDownload,
} from '../lib/backupExport.ts';
import {
  acknowledgeDrAlert,
  createLocalSnapshot,
  deleteLocalSnapshot,
  fetchDrDashboard,
  fetchLocalExportPayload,
  getSnapshotPayloadForRestore,
  listLocalSnapshots,
  previewLocalRestore,
  requestSignedDownloadLink,
  restoreLocalDbBackup,
  updateRetentionPolicy,
  verifyAllLocalSnapshots,
  verifySingleSnapshot,
  type BackupModuleKey,
  type BackupRetentionTier,
  type BackupSnapshotMeta,
  type DrDashboardTelemetry,
  type RestorePreviewSummary,
  type RetentionPolicy,
} from '../lib/localDbClient.ts';

interface AdminBackupCenterProps {
  token: string;
  restaurant: Restaurant;
  branches: Branch[];
  onBackupRestored?: () => void;
  onRefreshSession?: () => void;
}

interface PendingRestoreState {
  sourceLabel: string;
  sourceSnapshotId: string | null;
  payload: Record<string, unknown>;
  preview: RestorePreviewSummary;
  targetOrgId: string;
  selectedBranchIds: string[];
  selectedModules: BackupModuleKey[];
  mode: 'merge' | 'replace';
  restoreRoles: boolean;
  restorePermissions: boolean;
}

type DrSubTab = 'export' | 'history' | 'restores' | 'policy' | 'guide';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function AdminBackupCenter({
  token,
  restaurant,
  branches,
  onBackupRestored,
  onRefreshSession,
}: AdminBackupCenterProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [subTab, setSubTab] = useState<DrSubTab>('export');

  // Selective scope state
  const [selectedOrgId, setSelectedOrgId] = useState<string>('all');
  const [selectedBranchIds, setSelectedBranchIds] = useState<string[]>([]);
  const [selectedModules, setSelectedModules] = useState<BackupModuleKey[]>([
    ...ALL_CLIENT_BACKUP_MODULES,
  ]);
  const [includeRoles, setIncludeRoles] = useState(true);
  const [includePermissions, setIncludePermissions] = useState(true);
  const [snapshotLabel, setSnapshotLabel] = useState('');

  // History filter
  const [tierFilter, setTierFilter] = useState<'all' | BackupRetentionTier>('all');

  // Async & telemetry state
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [telemetry, setTelemetry] = useState<DrDashboardTelemetry | null>(null);
  const [snapshots, setSnapshots] = useState<BackupSnapshotMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Retention policy draft
  const [policyDraft, setPolicyDraft] = useState<RetentionPolicy | null>(null);

  // Restore preview modal state
  const [pendingRestore, setPendingRestore] = useState<PendingRestoreState | null>(null);
  const [restoring, setRestoring] = useState(false);

  const branchNameById = useMemo(
    () => new Map(branches.map((b) => [b.id, b.name])),
    [branches],
  );

  const loadAll = useCallback(async () => {
    setLoading(true);
    const [dashRes, snapRes] = await Promise.all([
      fetchDrDashboard(token, selectedOrgId),
      listLocalSnapshots(token, selectedOrgId),
    ]);
    if (dashRes.ok && dashRes.data) {
      setTelemetry(dashRes.data);
      setPolicyDraft((prev) => prev ?? dashRes.data!.policy);
    }
    if (snapRes.ok) {
      setSnapshots(snapRes.snapshots);
    } else if (snapRes.error) {
      setNotice({ kind: 'err', text: snapRes.error });
    }
    setLoading(false);
  }, [token, selectedOrgId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const toggleBranch = (branchId: string) => {
    setSelectedBranchIds((prev) =>
      prev.includes(branchId) ? prev.filter((id) => id !== branchId) : [...prev, branchId],
    );
  };

  const toggleModule = (mod: BackupModuleKey) => {
    setSelectedModules((prev) =>
      prev.includes(mod) ? prev.filter((m) => m !== mod) : [...prev, mod],
    );
  };

  const downloadViaSignedLink = async (params: {
    kind: 'snapshot' | 'export';
    snapshotId?: string;
    format: 'json' | 'csv' | 'zip' | 'sqlite';
    label: string;
  }) => {
    const linkRes = await requestSignedDownloadLink(token, {
      kind: params.kind,
      snapshotId: params.snapshotId,
      orgId: selectedOrgId,
      branchIds: selectedBranchIds,
      modules: selectedModules,
      includeRoles,
      includePermissions,
      format: params.format,
    });
    if (!linkRes.ok || !linkRes.url) {
      setNotice({ kind: 'err', text: linkRes.error || 'Could not generate secure download link.' });
      return;
    }
    const resp = await fetch(linkRes.url);
    if (!resp.ok) {
      const errJson = (await resp.json().catch(() => ({}))) as { error?: string };
      setNotice({ kind: 'err', text: errJson.error || 'Secure download failed.' });
      return;
    }
    const blob = await resp.blob();
    const header = resp.headers.get('Content-Disposition');
    const match = header ? /filename="([^"]+)"/.exec(header) : null;
    const filename =
      match?.[1] ||
      `fyntric-${params.format === 'sqlite' ? 'db.sqlite' : `${params.format}.zip`}`;
    triggerBlobDownload(blob, filename);
    setNotice({ kind: 'ok', text: `Downloaded ${params.label} via short-lived signed link.` });
  };

  const handleExportFormat = async (format: 'json' | 'csv' | 'zip' | 'pdf' | 'sqlite') => {
    if (format !== 'sqlite' && selectedModules.length === 0) {
      setNotice({ kind: 'err', text: 'Select at least one data module to export.' });
      return;
    }
    setBusyAction(`export-${format}`);
    setNotice(null);
    try {
      if (format === 'pdf') {
        const res = await fetchLocalExportPayload(token, {
          orgId: selectedOrgId,
          branchIds: selectedBranchIds,
          modules: selectedModules,
          includeRoles,
          includePermissions,
        });
        if (!res.ok || !res.payload) {
          setNotice({ kind: 'err', text: res.error || 'Could not generate PDF summary report.' });
          return;
        }
        downloadBackupSummaryPdf({ restaurant, branches, payload: res.payload });
        setNotice({ kind: 'ok', text: 'Downloaded PDF backup summary report.' });
        return;
      }

      const labelMap = {
        json: 'JSON backup',
        csv: 'CSV spreadsheets ZIP',
        zip: 'Full ZIP bundle',
        sqlite: 'SQLite database snapshot',
      };
      await downloadViaSignedLink({
        kind: 'export',
        format,
        label: labelMap[format],
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateSnapshot = async () => {
    if (selectedModules.length === 0) {
      setNotice({ kind: 'err', text: 'Select at least one module before saving a snapshot.' });
      return;
    }
    setBusyAction('snapshot-create');
    setNotice(null);
    try {
      const res = await createLocalSnapshot(token, {
        label: snapshotLabel.trim() || undefined,
        orgId: selectedOrgId,
        branchIds: selectedBranchIds,
        modules: selectedModules,
        includeRoles,
        includePermissions,
      });
      if (!res.ok || !res.snapshot) {
        setNotice({ kind: 'err', text: res.error || 'Could not save encrypted snapshot.' });
        return;
      }
      setSnapshotLabel('');
      setNotice({
        kind: 'ok',
        text: `Saved encrypted snapshot "${res.snapshot.label}" (SHA-256 verified).`,
      });
      await loadAll();
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerifyOne = async (snap: BackupSnapshotMeta) => {
    setBusyAction(`verify-${snap.id}`);
    setNotice(null);
    try {
      const res = await verifySingleSnapshot(token, snap.id);
      if (res.ok) {
        setNotice({
          kind: 'ok',
          text: `Verified "${snap.label}" — AES-256-GCM tag and SHA-256 checksum intact (${res.recordCount ?? 0} records).`,
        });
      } else {
        setNotice({
          kind: 'err',
          text: `Integrity failure on "${snap.label}": ${res.error || res.status}.`,
        });
      }
      await loadAll();
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerifyAll = async () => {
    setBusyAction('verify-all');
    setNotice(null);
    try {
      const res = await verifyAllLocalSnapshots(token, selectedOrgId);
      if (!res.ok) {
        setNotice({ kind: 'err', text: res.error || 'Could not verify snapshots.' });
        return;
      }
      setNotice({
        kind: res.corrupted === 0 ? 'ok' : 'err',
        text: `Verified ${res.verified} of ${res.total} snapshot(s)${res.corrupted > 0 ? ` — ${res.corrupted} corrupted` : ''}.`,
      });
      await loadAll();
    } finally {
      setBusyAction(null);
    }
  };

  const handleAckAlert = async (alertId: string) => {
    const res = await acknowledgeDrAlert(token, alertId);
    if (res.ok) {
      await loadAll();
    } else {
      setNotice({ kind: 'err', text: res.error || 'Could not acknowledge alert.' });
    }
  };

  const handleOpenSnapshotRestore = async (snap: BackupSnapshotMeta) => {
    setBusyAction(`preview-${snap.id}`);
    setNotice(null);
    try {
      const targetOrgId = selectedOrgId === 'all' ? snap.orgId || 'all' : selectedOrgId;
      const res = await getSnapshotPayloadForRestore(token, snap.id, targetOrgId);
      if (!res.ok || !res.payload || !res.preview) {
        setNotice({ kind: 'err', text: res.error || 'Could not load snapshot preview.' });
        return;
      }
      setPendingRestore({
        sourceLabel: snap.label,
        sourceSnapshotId: snap.id,
        payload: res.payload,
        preview: res.preview,
        targetOrgId,
        selectedBranchIds: [],
        selectedModules: res.preview.modules.map((m) => m.module),
        mode: 'merge',
        restoreRoles: res.preview.includesRoles,
        restorePermissions: res.preview.includesPermissions,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleFileUpload = async (file: File) => {
    if (file.size > 10 * 1024 * 1024) {
      setNotice({ kind: 'err', text: 'Backup file exceeds the 10 MB upload limit.' });
      return;
    }
    setBusyAction('upload-preview');
    setNotice(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const res = await previewLocalRestore(token, parsed, {
        targetOrgId: selectedOrgId,
        mode: 'merge',
      });
      if (!res.ok || !res.preview) {
        setNotice({ kind: 'err', text: res.error || 'Selected file could not be validated.' });
        return;
      }
      setPendingRestore({
        sourceLabel: file.name,
        sourceSnapshotId: null,
        payload: parsed,
        preview: res.preview,
        targetOrgId: selectedOrgId,
        selectedBranchIds: [],
        selectedModules: res.preview.modules.map((m) => m.module),
        mode: 'merge',
        restoreRoles: res.preview.includesRoles,
        restorePermissions: res.preview.includesPermissions,
      });
    } catch {
      setNotice({ kind: 'err', text: 'Selected file is not valid JSON backup data.' });
    } finally {
      setBusyAction(null);
    }
  };

  const refreshPendingPreview = async (next: PendingRestoreState) => {
    setPendingRestore(next);
    const res = await previewLocalRestore(token, next.payload, {
      targetOrgId: next.targetOrgId,
      branchIds: next.selectedBranchIds,
      mode: next.mode,
    });
    if (res.ok && res.preview) {
      setPendingRestore((cur) => (cur ? { ...cur, preview: res.preview! } : cur));
    }
  };

  const handleConfirmRestore = async () => {
    if (!pendingRestore) return;
    if (
      pendingRestore.selectedModules.length === 0 &&
      !pendingRestore.restoreRoles &&
      !pendingRestore.restorePermissions
    ) {
      setNotice({ kind: 'err', text: 'Select at least one module, role template, or permission set to restore.' });
      return;
    }
    setRestoring(true);
    setNotice(null);
    try {
      const res = await restoreLocalDbBackup(token, {
        payload: pendingRestore.payload,
        sourceLabel: pendingRestore.sourceLabel,
        sourceSnapshotId: pendingRestore.sourceSnapshotId,
        targetOrgId: pendingRestore.targetOrgId,
        branchIds: pendingRestore.selectedBranchIds,
        modules: pendingRestore.selectedModules,
        mode: pendingRestore.mode,
        restoreRoles: pendingRestore.restoreRoles,
        restorePermissions: pendingRestore.restorePermissions,
      });
      if (!res.ok || !res.verified) {
        setNotice({
          kind: 'err',
          text: `Restore ${res.status || 'failed'}: ${res.error || 'Operation was not verified.'}${res.safetySnapshotId ? ` Safety snapshot saved (${res.safetySnapshotId}).` : ''}`,
        });
        await loadAll();
        return;
      }
      setPendingRestore(null);
      setNotice({
        kind: 'ok',
        text: `Verified ${res.mode} restore (+${res.inserted ?? 0} added, ~${res.updated ?? 0} updated, -${res.deleted ?? 0} replaced${res.rolesRestored ? ', RBAC updated' : ''}). Pre-restore safety snapshot saved.`,
      });
      await loadAll();
      onBackupRestored?.();
      if (res.rolesRestored && res.rolesRestored > 0) {
        onRefreshSession?.();
      }
    } finally {
      setRestoring(false);
    }
  };

  const handleDeleteSnapshot = async (snapId: string) => {
    setBusyAction(`del-${snapId}`);
    setNotice(null);
    try {
      const res = await deleteLocalSnapshot(token, snapId);
      if (!res.ok) {
        setNotice({ kind: 'err', text: res.error || 'Could not delete snapshot.' });
        return;
      }
      setConfirmDeleteId(null);
      setNotice({ kind: 'ok', text: 'Deleted snapshot from encrypted vault.' });
      await loadAll();
    } finally {
      setBusyAction(null);
    }
  };

  const handleSavePolicy = async () => {
    if (!policyDraft) return;
    setBusyAction('save-policy');
    setNotice(null);
    try {
      const res = await updateRetentionPolicy(token, policyDraft);
      if (!res.ok || !res.policy) {
        setNotice({ kind: 'err', text: res.error || 'Could not save retention policy.' });
        return;
      }
      setPolicyDraft(res.policy);
      setNotice({ kind: 'ok', text: 'Saved retention and schedule policy.' });
      await loadAll();
    } finally {
      setBusyAction(null);
    }
  };

  const filteredSnapshots = useMemo(() => {
    if (tierFilter === 'all') return snapshots;
    return snapshots.filter((s) => s.retentionTier === tierFilter);
  }, [snapshots, tierFilter]);

  const openAlerts = telemetry?.alerts.filter((a) => !a.acknowledged) ?? [];
  const noModulesSelected = selectedModules.length === 0;

  return (
    <div className="space-y-6">
      <input
        ref={fileInputRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void handleFileUpload(file);
        }}
      />

      {/* DR Status KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-[11px] font-medium text-slate-500">Last Successful Backup</p>
          <p className="mt-1.5 text-sm font-bold text-slate-900 font-mono tabular-nums">
            {telemetry?.lastSuccessfulBackup
              ? new Date(telemetry.lastSuccessfulBackup.createdAtMs).toLocaleDateString()
              : 'None yet'}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5 truncate">
            {telemetry?.lastSuccessfulBackup
              ? `${telemetry.lastSuccessfulBackup.recordCount} records · ${telemetry.lastSuccessfulBackup.triggerType}`
              : 'Create first snapshot below'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-[11px] font-medium text-slate-500">Next Scheduled Backup</p>
          <p className="mt-1.5 text-sm font-bold text-slate-900 font-mono tabular-nums">
            {telemetry
              ? new Date(telemetry.nextScheduledBackupMs).toLocaleString([], {
                  month: 'short',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })
              : '—'}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
            Daily ({telemetry?.policy.daily ?? 14}) · Weekly ({telemetry?.policy.weekly ?? 8}) · Monthly ({telemetry?.policy.monthly ?? 12})
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-[11px] font-medium text-slate-500">Backup Vault Storage</p>
          <p className="mt-1.5 text-sm font-bold text-slate-900 font-mono tabular-nums">
            {telemetry ? formatBytes(telemetry.storage.vaultBytes) : '—'}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
            DB {telemetry ? formatBytes(telemetry.storage.productionDbBytes) : '—'} ·{' '}
            {telemetry?.storage.encryptedCount ?? 0} encrypted
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-[11px] font-medium text-slate-500">Recovery Status</p>
          <p
            className={`mt-1.5 text-sm font-bold ${
              telemetry?.recoveryStatus === 'healthy'
                ? 'text-emerald-700'
                : telemetry?.recoveryStatus === 'degraded'
                  ? 'text-rose-700'
                  : 'text-amber-700'
            }`}
          >
            {telemetry?.recoveryStatus === 'healthy'
              ? 'Healthy & Verified'
              : telemetry?.recoveryStatus === 'degraded'
                ? 'Action Required'
                : 'Awaiting Backup'}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            SQLite {telemetry?.databaseIntegrity.ok ? 'integrity ok' : 'check pending'} · Separate vault
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-[11px] font-medium text-slate-500">Open Alerts</p>
          <p
            className={`mt-1.5 text-sm font-bold font-mono tabular-nums ${
              openAlerts.length > 0 ? 'text-rose-700' : 'text-slate-900'
            }`}
          >
            {openAlerts.length}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
            {telemetry?.restoreHistory.length ?? 0} restore events logged
          </p>
        </div>
      </div>

      {/* Active Failure / Integrity Alerts */}
      {openAlerts.length > 0 && (
        <div className="bg-rose-50 border border-rose-200 rounded-xl p-4 space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-rose-900">
            <AlertTriangle className="w-4 h-4 text-rose-600" />
            Backup &amp; Recovery Alerts ({openAlerts.length})
          </div>
          <div className="divide-y divide-rose-200/70">
            {openAlerts.slice(0, 5).map((al) => (
              <div key={al.id} className="py-2 flex items-center justify-between gap-3 text-xs">
                <div className="min-w-0">
                  <p className="text-rose-900 font-medium">{al.message}</p>
                  <p className="text-[11px] text-rose-700/80 font-mono tabular-nums">
                    {new Date(al.createdAtMs).toLocaleString()} · {al.category}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleAckAlert(al.id)}
                  className="px-2.5 py-1 text-[11px] font-semibold bg-white border border-rose-200 text-rose-800 rounded-md hover:bg-rose-100 shrink-0"
                >
                  Acknowledge
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Feedback Banner */}
      {notice && (
        <div
          className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl border text-xs font-medium ${
            notice.kind === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="opacity-70 hover:opacity-100">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Sub-navigation tabs */}
      <div className="flex items-center gap-1 border-b border-slate-200 overflow-x-auto">
        {(
          [
            { id: 'export', label: 'Export & Backup', icon: Archive },
            { id: 'history', label: `Snapshot History (${snapshots.length})`, icon: History },
            { id: 'restores', label: `Restore History (${telemetry?.restoreHistory.length ?? 0})`, icon: RotateCcw },
            { id: 'policy', label: 'Retention & Policy', icon: SlidersHorizontal },
            { id: 'guide', label: 'Recovery Guide', icon: BookOpen },
          ] as const
        ).map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setSubTab(id)}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap shrink-0 ${
              subTab === id
                ? 'border-violet-600 text-violet-700'
                : 'border-transparent text-slate-500 hover:text-slate-900'
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            {label}
          </button>
        ))}
      </div>

      {/* TAB 1: EXPORT & BACKUP */}
      {subTab === 'export' && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 border-b border-slate-100 pb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Selective Backup &amp; Export</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                All snapshots are stored encrypted (AES-256-GCM) in a separate backup vault with SHA-256 checksums.
              </p>
            </div>
            <button
              type="button"
              disabled={Boolean(busyAction)}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold border border-slate-200 bg-white text-slate-800 rounded-lg hover:bg-slate-50 disabled:opacity-50 self-start whitespace-nowrap"
            >
              {busyAction === 'upload-preview' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Upload className="w-3.5 h-3.5" />
              )}
              Upload JSON to Restore
            </button>
          </div>

          {/* Organization Scope */}
          <div className="space-y-2">
            <span className="text-xs font-semibold text-slate-700">Organization Scope</span>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setSelectedOrgId('all')}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                  selectedOrgId === 'all'
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                All Organizations
              </button>
              <button
                type="button"
                onClick={() => setSelectedOrgId(restaurant.restaurantId)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                  selectedOrgId === restaurant.restaurantId
                    ? 'bg-violet-600 text-white border-violet-600'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {restaurant.name} ({restaurant.restaurantId})
              </button>
            </div>
          </div>

          {/* Branch Scope */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-700">Branches</span>
              <span className="text-[11px] text-slate-500 font-mono tabular-nums">
                {selectedBranchIds.length === 0
                  ? `All Branches (${branches.length})`
                  : `${selectedBranchIds.length} selected`}
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setSelectedBranchIds([])}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                  selectedBranchIds.length === 0
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                All Branches
              </button>
              {branches.map((br) => {
                const active = selectedBranchIds.includes(br.id);
                return (
                  <button
                    key={br.id}
                    type="button"
                    onClick={() => toggleBranch(br.id)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                      active
                        ? 'bg-violet-600 text-white border-violet-600'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {active && <Check className="w-3 h-3" />}
                    {br.name}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Module Scope */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-700">
                Data Modules ({selectedModules.length} / {ALL_CLIENT_BACKUP_MODULES.length})
              </span>
              <div className="flex items-center gap-3 text-xs">
                <button
                  type="button"
                  onClick={() => setSelectedModules([...ALL_CLIENT_BACKUP_MODULES])}
                  className="font-medium text-violet-700 hover:underline"
                >
                  Select All
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedModules([])}
                  className="font-medium text-slate-500 hover:text-slate-800"
                >
                  Clear
                </button>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {ALL_CLIENT_BACKUP_MODULES.map((mod) => {
                const checked = selectedModules.includes(mod);
                return (
                  <label
                    key={mod}
                    className={`flex items-center gap-2.5 px-3 py-2 rounded-lg border text-xs cursor-pointer transition-colors ${
                      checked
                        ? 'border-violet-200 bg-violet-50/60 text-slate-900 font-medium'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleModule(mod)}
                      className="rounded border-slate-300 text-violet-600 focus:ring-violet-500"
                    />
                    <span>{BACKUP_MODULE_LABELS[mod]}</span>
                  </label>
                );
              })}
            </div>
          </div>

          {/* Independent Role Template & Permission checkboxes */}
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-5">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeRoles}
                  onChange={(e) => setIncludeRoles(e.target.checked)}
                  className="rounded border-slate-300 text-violet-600 focus:ring-violet-500"
                />
                Include role templates
              </label>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includePermissions}
                  onChange={(e) => setIncludePermissions(e.target.checked)}
                  className="rounded border-slate-300 text-violet-600 focus:ring-violet-500"
                />
                Include permissions
              </label>
            </div>
            <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-500">
              <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              Passwords, tokens &amp; session secrets are never exported
            </span>
          </div>

          {/* Export Formats */}
          <div className="pt-4 border-t border-slate-100 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={noModulesSelected || Boolean(busyAction)}
              onClick={() => void handleExportFormat('json')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold border border-slate-200 bg-white text-slate-800 rounded-lg hover:bg-slate-50 disabled:opacity-45 whitespace-nowrap"
            >
              {busyAction === 'export-json' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileJson className="w-3.5 h-3.5" />}
              JSON
            </button>
            <button
              type="button"
              disabled={noModulesSelected || Boolean(busyAction)}
              onClick={() => void handleExportFormat('csv')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold border border-slate-200 bg-white text-slate-800 rounded-lg hover:bg-slate-50 disabled:opacity-45 whitespace-nowrap"
            >
              {busyAction === 'export-csv' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileSpreadsheet className="w-3.5 h-3.5" />}
              CSV ZIP
            </button>
            <button
              type="button"
              disabled={noModulesSelected || Boolean(busyAction)}
              onClick={() => void handleExportFormat('pdf')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold border border-slate-200 bg-white text-slate-800 rounded-lg hover:bg-slate-50 disabled:opacity-45 whitespace-nowrap"
            >
              {busyAction === 'export-pdf' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileText className="w-3.5 h-3.5" />}
              PDF Summary
            </button>
            <button
              type="button"
              disabled={Boolean(busyAction)}
              onClick={() => void handleExportFormat('sqlite')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold border border-slate-200 bg-white text-slate-800 rounded-lg hover:bg-slate-50 disabled:opacity-45 whitespace-nowrap"
            >
              {busyAction === 'export-sqlite' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Database className="w-3.5 h-3.5" />}
              SQLite Snapshot
            </button>
            <button
              type="button"
              disabled={noModulesSelected || Boolean(busyAction)}
              onClick={() => void handleExportFormat('zip')}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-violet-600 text-white rounded-lg hover:bg-violet-700 disabled:opacity-45 whitespace-nowrap"
            >
              {busyAction === 'export-zip' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Archive className="w-3.5 h-3.5" />}
              Full ZIP Bundle
            </button>
          </div>

          {/* Manual Snapshot Bar */}
          <div className="pt-4 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center gap-2">
            <input
              type="text"
              value={snapshotLabel}
              onChange={(e) => setSnapshotLabel(e.target.value)}
              maxLength={120}
              placeholder="Optional snapshot label (e.g. Pre-release checkpoint)"
              className="flex-1 px-3 py-2 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-violet-500/30 focus:border-violet-400"
            />
            <button
              type="button"
              disabled={noModulesSelected || Boolean(busyAction)}
              onClick={() => void handleCreateSnapshot()}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-45 whitespace-nowrap"
            >
              {busyAction === 'snapshot-create' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
              Save Encrypted Snapshot
            </button>
          </div>
        </section>
      )}

      {/* TAB 2: SNAPSHOT HISTORY */}
      {subTab === 'history' && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(['all', 'daily', 'weekly', 'monthly', 'manual', 'safety'] as const).map((tier) => (
                <button
                  key={tier}
                  type="button"
                  onClick={() => setTierFilter(tier)}
                  className={`px-2.5 py-1 text-[11px] font-semibold rounded-md border transition-colors ${
                    tierFilter === tier
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {tier === 'all' ? 'All' : tier.charAt(0).toUpperCase() + tier.slice(1)}
                  {tier !== 'all' && telemetry ? ` (${telemetry.countsByTier[tier]})` : ''}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busyAction === 'verify-all' || snapshots.length === 0}
                onClick={() => void handleVerifyAll()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border border-slate-200 bg-white text-slate-800 rounded-lg hover:bg-slate-50 disabled:opacity-45"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                Verify All
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={() => void loadAll()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-200 bg-white text-slate-700 rounded-lg hover:bg-slate-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>
          </div>

          {filteredSnapshots.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500">
              No snapshots match this retention tier yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 text-left">
                  <tr>
                    <th className="py-2.5 px-4 font-medium">Snapshot</th>
                    <th className="py-2.5 px-3 font-medium">Tier &amp; Org</th>
                    <th className="py-2.5 px-3 font-medium">Integrity</th>
                    <th className="py-2.5 px-3 font-medium text-right">Records</th>
                    <th className="py-2.5 px-3 font-medium text-right">Size</th>
                    <th className="py-2.5 px-4 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredSnapshots.map((snap) => {
                    const isConfirming = confirmDeleteId === snap.id;
                    const scopeDesc =
                      snap.branchIds.length === 0
                        ? 'All branches'
                        : snap.branchIds.map((id) => branchNameById.get(id) || id).join(', ');
                    return (
                      <tr key={snap.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900">{snap.label}</div>
                          <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                            {new Date(snap.createdAtMs).toLocaleString()} · {scopeDesc}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-slate-700 whitespace-nowrap">
                          <div className="font-medium capitalize">{snap.retentionTier}</div>
                          <div className="text-[11px] text-slate-500 font-mono">
                            {snap.orgId === 'all' ? 'All orgs' : snap.orgId}
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span
                            className={`font-semibold ${
                              snap.verificationStatus === 'verified'
                                ? 'text-emerald-700'
                                : snap.verificationStatus === 'corrupted'
                                  ? 'text-rose-700'
                                  : 'text-slate-500'
                            }`}
                          >
                            {snap.verificationStatus === 'verified'
                              ? 'Verified'
                              : snap.verificationStatus === 'corrupted'
                                ? 'Corrupted'
                                : 'Unchecked'}
                          </span>
                          <div className="text-[11px] text-slate-500">
                            {snap.encrypted ? 'AES-256-GCM' : 'Legacy JSON'}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-800">
                          {snap.recordCount}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                          {formatBytes(snap.fileSizeBytes)}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={Boolean(busyAction)}
                              onClick={() => void handleVerifyOne(snap)}
                              className="px-2 py-1 text-[11px] font-semibold border border-slate-200 bg-white text-slate-700 rounded-md hover:bg-slate-50 disabled:opacity-45"
                            >
                              Verify
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(busyAction)}
                              onClick={() =>
                                void downloadViaSignedLink({
                                  kind: 'snapshot',
                                  snapshotId: snap.id,
                                  format: 'json',
                                  label: `${snap.label} (JSON)`,
                                })
                              }
                              className="px-2 py-1 text-[11px] font-semibold border border-slate-200 bg-white text-slate-700 rounded-md hover:bg-slate-50 disabled:opacity-45"
                            >
                              JSON
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(busyAction)}
                              onClick={() =>
                                void downloadViaSignedLink({
                                  kind: 'snapshot',
                                  snapshotId: snap.id,
                                  format: 'zip',
                                  label: `${snap.label} (ZIP)`,
                                })
                              }
                              className="px-2 py-1 text-[11px] font-semibold border border-slate-200 bg-white text-slate-700 rounded-md hover:bg-slate-50 disabled:opacity-45"
                            >
                              ZIP
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(busyAction)}
                              onClick={() => void handleOpenSnapshotRestore(snap)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold border border-violet-200 bg-violet-50 text-violet-700 rounded-md hover:bg-violet-100 disabled:opacity-45"
                            >
                              <RotateCcw className="w-3 h-3" />
                              Restore
                            </button>
                            {isConfirming ? (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={Boolean(busyAction)}
                                  onClick={() => void handleDeleteSnapshot(snap.id)}
                                  className="px-2 py-1 text-[11px] font-semibold bg-rose-600 text-white rounded-md hover:bg-rose-700"
                                >
                                  Delete
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="px-2 py-1 text-[11px] font-medium border border-slate-200 bg-white text-slate-600 rounded-md"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(snap.id)}
                                className="p-1.5 text-slate-400 hover:text-rose-600 rounded-md"
                                title="Delete snapshot"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* TAB 3: RESTORE HISTORY */}
      {subTab === 'restores' && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100">
            <h2 className="text-base font-semibold text-slate-900">Restore Audit History</h2>
            <p className="text-xs text-slate-500">
              Every restore automatically saves a pre-restore safety snapshot, runs inside one atomic SQLite transaction, and verifies restored records before reporting success.
            </p>
          </div>
          {!telemetry || telemetry.restoreHistory.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500">
              No restore operations recorded yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 text-left">
                  <tr>
                    <th className="py-2.5 px-4 font-medium">Source &amp; Timestamp</th>
                    <th className="py-2.5 px-3 font-medium">Actor &amp; Org</th>
                    <th className="py-2.5 px-3 font-medium">Mode</th>
                    <th className="py-2.5 px-3 font-medium">Status</th>
                    <th className="py-2.5 px-3 font-medium text-right">Changes</th>
                    <th className="py-2.5 px-4 font-medium">Safety Snapshot</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {telemetry.restoreHistory.map((rh) => (
                    <tr key={rh.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-900">{rh.sourceLabel}</div>
                        <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                          {new Date(rh.createdAtMs).toLocaleString()}
                        </div>
                        {rh.errorMessage && (
                          <div className="text-[11px] text-rose-700 mt-0.5">{rh.errorMessage}</div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-slate-700">
                        <div>{rh.actorEmail}</div>
                        <div className="text-[11px] text-slate-500 font-mono">{rh.orgId}</div>
                      </td>
                      <td className="py-3 px-3 capitalize text-slate-700">{rh.mode}</td>
                      <td className="py-3 px-3 font-semibold whitespace-nowrap">
                        <span
                          className={
                            rh.status === 'verified'
                              ? 'text-emerald-700'
                              : rh.status === 'rolled_back'
                                ? 'text-amber-700'
                                : 'text-rose-700'
                          }
                        >
                          {rh.status === 'verified'
                            ? 'Verified'
                            : rh.status === 'rolled_back'
                              ? 'Rolled Back'
                              : 'Failed'}
                        </span>
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        +{rh.insertedCount} / ~{rh.updatedCount} / -{rh.deletedCount}
                      </td>
                      <td className="py-3 px-4 font-mono text-[11px] text-slate-500">
                        {rh.safetySnapshotId || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* TAB 4: RETENTION & POLICY */}
      {subTab === 'policy' && policyDraft && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Retention &amp; Schedule Policy</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Older snapshots exceeding these counts are pruned automatically after each backup run.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {(
              [
                { key: 'daily', label: 'Daily Backups Kept', min: 1, max: 90 },
                { key: 'weekly', label: 'Weekly Backups Kept', min: 1, max: 52 },
                { key: 'monthly', label: 'Monthly Backups Kept', min: 1, max: 36 },
                { key: 'manual', label: 'Manual Snapshots Kept', min: 1, max: 100 },
                { key: 'safety', label: 'Pre-Restore Safety Snapshots', min: 2, max: 30 },
                { key: 'scheduledHourUtc', label: 'Preferred Backup Hour (UTC)', min: 0, max: 23 },
              ] as const
            ).map(({ key, label, min, max }) => (
              <label key={key} className="space-y-1.5 text-xs">
                <span className="font-medium text-slate-700">{label}</span>
                <input
                  type="number"
                  min={min}
                  max={max}
                  value={policyDraft[key]}
                  onChange={(e) =>
                    setPolicyDraft((prev) =>
                      prev ? { ...prev, [key]: Number(e.target.value) } : prev,
                    )
                  }
                  className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg"
                />
              </label>
            ))}
            <label className="space-y-1.5 text-xs">
              <span className="font-medium text-slate-700">Weekly Backup Day (UTC)</span>
              <select
                value={policyDraft.weeklyDayUtc}
                onChange={(e) =>
                  setPolicyDraft((prev) =>
                    prev ? { ...prev, weeklyDayUtc: Number(e.target.value) } : prev,
                  )
                }
                className="w-full px-3 py-2 border border-slate-200 rounded-lg bg-white"
              >
                {WEEKDAYS.map((d, i) => (
                  <option key={d} value={i}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1.5 text-xs">
              <span className="font-medium text-slate-700">Monthly Archive Day (1–28)</span>
              <input
                type="number"
                min={1}
                max={28}
                value={policyDraft.monthlyDayUtc}
                onChange={(e) =>
                  setPolicyDraft((prev) =>
                    prev ? { ...prev, monthlyDayUtc: Number(e.target.value) } : prev,
                  )
                }
                className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg"
              />
            </label>
          </div>
          <div className="flex justify-end pt-2 border-t border-slate-100">
            <button
              type="button"
              disabled={busyAction === 'save-policy'}
              onClick={() => void handleSavePolicy()}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-violet-600 text-white rounded-lg hover:bg-violet-700 disabled:opacity-45"
            >
              {busyAction === 'save-policy' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Save Policy
            </button>
          </div>
        </section>
      )}

      {/* TAB 5: RECOVERY GUIDE */}
      {subTab === 'guide' && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5 text-xs text-slate-700 leading-relaxed">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Disaster Recovery Documentation</h2>
            <p className="text-slate-500 mt-0.5">
              Architecture, key management, offline SQLite recovery, and Cloud Firestore point-in-time recovery steps.
            </p>
          </div>
          <div className="space-y-2 border-t border-slate-100 pt-4">
            <h3 className="text-sm font-semibold text-slate-900">1. Separate Encrypted Backup Vault</h3>
            <p>
              Production SQLite data lives in <span className="font-mono text-slate-900">data/dineflow.sqlite</span>. Encrypted snapshots are isolated in a separate directory (<span className="font-mono text-slate-900">backups-vault/</span> by default, configurable via <span className="font-mono text-slate-900">BACKUP_STORAGE_DIR</span>). Every stored snapshot uses <strong>AES-256-GCM</strong> encryption with a per-file random IV, authentication tag, and SHA-256 checksum. Store your <span className="font-mono text-slate-900">BACKUP_ENCRYPTION_KEY</span> securely outside the server; without it, encrypted vault archives cannot be decrypted.
            </p>
          </div>
          <div className="space-y-2 border-t border-slate-100 pt-4">
            <h3 className="text-sm font-semibold text-slate-900">2. Safe Transactional Restore Procedure</h3>
            <ol className="list-decimal list-inside space-y-1 text-slate-600">
              <li>Run <strong>Verify All</strong> on Snapshot History before restoring from an archive.</li>
              <li>Use <strong>Restore</strong> on a verified snapshot or upload a JSON export to open the validation preview.</li>
              <li>Confirm organization ownership, branch scope, duplicate counts, and relationship checks.</li>
              <li>Choose <strong>Merge</strong> to add/update records safely, or <strong>Replace Selected</strong> to reset chosen modules within scope.</li>
              <li>An automatic encrypted <strong>pre-restore safety snapshot</strong> is saved before any mutation, and all updates run inside one atomic SQLite transaction with automatic rollback on failure and post-restore read-back verification.</li>
            </ol>
          </div>
          <div className="space-y-2 border-t border-slate-100 pt-4">
            <h3 className="text-sm font-semibold text-slate-900">3. Database-Native SQLite &amp; Firestore Point-in-Time Recovery (PITR)</h3>
            <p>
              <strong>Local SQLite:</strong> Use <em>SQLite Snapshot</em> to export a transactionally consistent copy via <span className="font-mono text-slate-900">VACUUM INTO</span> while the app stays online. To recover offline, stop the server, replace <span className="font-mono text-slate-900">data/dineflow.sqlite</span> with the verified snapshot, remove stale <span className="font-mono text-slate-900">-wal/-shm</span> files, run <span className="font-mono text-slate-900">PRAGMA integrity_check;</span>, and restart.
            </p>
            <p>
              <strong>Cloud Firestore:</strong> Enable native Point-in-Time Recovery (PITR) and scheduled exports in the Google Cloud Console for database <span className="font-mono text-slate-900">ai-studio-f487b690-2dec-4b88-9c70-20f07c63a922</span>. Firestore native PITR lets you read or export any state from the past 7 days without risking accidental overwrites of live documents.
            </p>
          </div>
        </section>
      )}

      {/* Restore Preview Modal */}
      {pendingRestore && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold text-slate-900">Restore Validation &amp; Preview</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Source: <span className="font-medium text-slate-700">{pendingRestore.sourceLabel}</span>
                  {' · '}
                  Target Org: <span className="font-mono text-slate-700">{pendingRestore.targetOrgId}</span>
                </p>
              </div>
              <button
                type="button"
                disabled={restoring}
                onClick={() => setPendingRestore(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Summary Metrics */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 border-y border-slate-100 py-3">
              <div>
                <div className="text-[11px] text-slate-500">Total Records</div>
                <div className="text-base font-bold text-slate-900 font-mono tabular-nums">
                  {pendingRestore.preview.totalRecords}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Duplicates in File</div>
                <div className={`text-base font-bold font-mono tabular-nums ${pendingRestore.preview.duplicateCount > 0 ? 'text-amber-700' : 'text-slate-900'}`}>
                  {pendingRestore.preview.duplicateCount}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Secrets Stripped</div>
                <div className="text-base font-bold text-slate-900 font-mono tabular-nums">
                  {pendingRestore.preview.strippedSecretFields}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Relation Warnings</div>
                <div className={`text-base font-bold font-mono tabular-nums ${pendingRestore.preview.relationshipIssues.length > 0 ? 'text-amber-700' : 'text-slate-900'}`}>
                  {pendingRestore.preview.relationshipIssues.length}
                </div>
              </div>
            </div>

            {/* Warnings & security blocks */}
            {(pendingRestore.preview.warnings.length > 0 || pendingRestore.preview.relationshipIssues.length > 0) && (
              <div
                className={`rounded-xl border p-3 space-y-1.5 ${
                  pendingRestore.preview.securityBlocked
                    ? 'border-rose-200 bg-rose-50 text-rose-900'
                    : 'border-amber-200 bg-amber-50 text-amber-900'
                }`}
              >
                {pendingRestore.preview.warnings.map((w, idx) => (
                  <div key={idx} className="flex items-start gap-2 text-xs">
                    <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                    <span>{w}</span>
                  </div>
                ))}
                {pendingRestore.preview.relationshipIssues.slice(0, 4).map((iss, idx) => (
                  <div key={`rel-${idx}`} className="text-[11px] pl-5 opacity-90">
                    {iss.module}/{iss.recordId}: {iss.message}
                  </div>
                ))}
              </div>
            )}

            {/* Mode + Target Branch filter */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void refreshPendingPreview({ ...pendingRestore, mode: 'merge' })}
                className={`px-3 py-2.5 rounded-lg border text-left transition-colors ${
                  pendingRestore.mode === 'merge'
                    ? 'border-violet-600 bg-violet-50/70'
                    : 'border-slate-200 bg-white hover:bg-slate-50'
                }`}
              >
                <div className="text-xs font-semibold text-slate-900">Merge Mode</div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  Inserts new records and updates matching IDs safely.
                </div>
              </button>
              <button
                type="button"
                onClick={() => void refreshPendingPreview({ ...pendingRestore, mode: 'replace' })}
                className={`px-3 py-2.5 rounded-lg border text-left transition-colors ${
                  pendingRestore.mode === 'replace'
                    ? 'border-rose-500 bg-rose-50/60'
                    : 'border-slate-200 bg-white hover:bg-slate-50'
                }`}
              >
                <div className="text-xs font-semibold text-slate-900">Replace Selected</div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  Replaces selected modules inside target org/branch scope.
                </div>
              </button>
            </div>

            {/* Optional branch-level restore filter */}
            {pendingRestore.preview.detectedBranchIds.length > 0 && (
              <div className="space-y-1.5">
                <span className="text-xs font-semibold text-slate-700">Branch Scope (optional)</span>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => void refreshPendingPreview({ ...pendingRestore, selectedBranchIds: [] })}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded-md border ${
                      pendingRestore.selectedBranchIds.length === 0
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-700 border-slate-200'
                    }`}
                  >
                    All Branches in File
                  </button>
                  {pendingRestore.preview.detectedBranchIds.map((brId) => {
                    const active = pendingRestore.selectedBranchIds.includes(brId);
                    return (
                      <button
                        key={brId}
                        type="button"
                        onClick={() => {
                          const nextIds = active
                            ? pendingRestore.selectedBranchIds.filter((x) => x !== brId)
                            : [...pendingRestore.selectedBranchIds, brId];
                          void refreshPendingPreview({ ...pendingRestore, selectedBranchIds: nextIds });
                        }}
                        className={`px-2.5 py-1 text-[11px] font-medium rounded-md border ${
                          active
                            ? 'bg-violet-600 text-white border-violet-600'
                            : 'bg-white text-slate-700 border-slate-200'
                        }`}
                      >
                        {branchNameById.get(brId) || brId}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Module Plan Table */}
            <div className="border border-slate-200 rounded-xl overflow-hidden">
              <div className="bg-slate-50 px-3 py-2 flex items-center justify-between text-[11px] font-semibold text-slate-500 border-b border-slate-200">
                <span>Module</span>
                <span>Plan (+add / ~update / -replace)</span>
              </div>
              <div className="divide-y divide-slate-100 max-h-56 overflow-y-auto">
                {pendingRestore.preview.modules.map((m) => {
                  const checked = pendingRestore.selectedModules.includes(m.module);
                  return (
                    <label
                      key={m.module}
                      className="flex items-center justify-between px-3 py-2 text-xs hover:bg-slate-50 cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2.5">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setPendingRestore((prev) => {
                              if (!prev) return prev;
                              const next = prev.selectedModules.includes(m.module)
                                ? prev.selectedModules.filter((x) => x !== m.module)
                                : [...prev.selectedModules, m.module];
                              return { ...prev, selectedModules: next };
                            })
                          }
                          className="rounded border-slate-300 text-violet-600 focus:ring-violet-500"
                        />
                        <span className="font-medium text-slate-800">
                          {BACKUP_MODULE_LABELS[m.module]}
                        </span>
                      </span>
                      <span className="font-mono tabular-nums text-[11px] text-slate-600">
                        +{m.willInsert} / ~{m.willUpdate} / -{m.willDelete}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            {/* Independent Role / Permission toggles */}
            {(pendingRestore.preview.includesRoles || pendingRestore.preview.includesPermissions) && (
              <div className="flex flex-wrap gap-5">
                {pendingRestore.preview.includesRoles && (
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={pendingRestore.restoreRoles}
                      onChange={(e) =>
                        setPendingRestore((p) => (p ? { ...p, restoreRoles: e.target.checked } : p))
                      }
                      className="rounded border-slate-300 text-violet-600 focus:ring-violet-500"
                    />
                    Restore role templates ({pendingRestore.preview.roleCount})
                  </label>
                )}
                {pendingRestore.preview.includesPermissions && (
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={pendingRestore.restorePermissions}
                      onChange={(e) =>
                        setPendingRestore((p) => (p ? { ...p, restorePermissions: e.target.checked } : p))
                      }
                      className="rounded border-slate-300 text-violet-600 focus:ring-violet-500"
                    />
                    Restore permissions ({pendingRestore.preview.permissionCount})
                  </label>
                )}
              </div>
            )}

            <p className="text-[11px] text-slate-500">
              An encrypted safety backup of the current state is saved automatically before restoring. The operation commits inside a single SQLite transaction and rolls back automatically on error.
            </p>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={restoring}
                onClick={() => setPendingRestore(null)}
                className="px-4 py-2 text-xs font-medium border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  restoring ||
                  !pendingRestore.preview.valid ||
                  pendingRestore.preview.securityBlocked ||
                  (pendingRestore.selectedModules.length === 0 &&
                    !pendingRestore.restoreRoles &&
                    !pendingRestore.restorePermissions)
                }
                onClick={() => void handleConfirmRestore()}
                className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white rounded-lg disabled:opacity-45 ${
                  pendingRestore.mode === 'replace'
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : 'bg-violet-600 hover:bg-violet-700'
                }`}
              >
                {restoring && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Confirm &amp; Verify Restore
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
