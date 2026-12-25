import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Building2,
  Check,
  KeyRound,
  Lock,
  Plus,
  Save,
  ShieldCheck,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type { Branch } from '../types.ts';
import {
  RBAC_ACTIONS,
  RBAC_MODULES,
  hasEffectivePermission,
  permKey,
  type EffectiveRbacSession,
  type PermissionKey,
  type RbacSnapshot,
  type RbacUser,
} from '../lib/rbacCatalog.ts';
import {
  deleteRoleFromCloud,
  persistBranchAccessToCloud,
  persistRolePermissionsToCloud,
  persistRoleToCloud,
  persistUserRoleToCloud,
} from '../lib/firestoreStore.ts';

interface AdminRolePermissionsProps {
  token: string;
  session: EffectiveRbacSession;
  restaurantId: string;
  branches: Branch[];
  onRefreshSession: () => void;
  onOpenFullPermissionCenter: () => void;
}

export function AdminRolePermissions({
  token,
  session,
  restaurantId,
  branches,
  onRefreshSession,
  onOpenFullPermissionCenter,
}: AdminRolePermissionsProps) {
  const [snapshot, setSnapshot] = useState<RbacSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [selectedRoleId, setSelectedRoleId] = useState<string>('role-manager');
  const [rolePermDraft, setRolePermDraft] = useState<Set<PermissionKey>>(new Set());
  const [showCreateRole, setShowCreateRole] = useState(false);
  const [newRoleName, setNewRoleName] = useState('');
  const [newRoleDesc, setNewRoleDesc] = useState('');

  // Inline Login / Password edit modal state
  const [credModalUser, setCredModalUser] = useState<RbacUser | null>(null);
  const [credUsername, setCredUsername] = useState('');
  const [credPassword, setCredPassword] = useState('');
  const [credMustChange, setCredMustChange] = useState(true);
  const [credError, setCredError] = useState('');

  const canEditPerms = hasEffectivePermission(session, 'permission_management', 'edit');
  const canCreateRoles = hasEffectivePermission(session, 'permission_management', 'create');
  const canDeleteRoles = hasEffectivePermission(session, 'permission_management', 'delete');
  const canEditUsers = hasEffectivePermission(session, 'user_management', 'edit');

  const notify = (kind: 'ok' | 'err', text: string) => {
    setBanner({ kind, text });
    window.setTimeout(() => setBanner(null), 4000);
  };

  const fetchSnapshot = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const res = await fetch('/api/rbac/snapshot', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Unable to load role permissions.' }));
        notify('err', err.error || 'Unable to load role permissions.');
        return;
      }
      const data = (await res.json()) as { snapshot: RbacSnapshot };
      setSnapshot(data.snapshot);
      if (
        data.snapshot.roles.length > 0 &&
        !data.snapshot.roles.some((r) => r.id === selectedRoleId)
      ) {
        setSelectedRoleId(data.snapshot.roles[0].id);
      }
    } catch {
      notify('err', 'Network error loading role permissions.');
    } finally {
      setLoading(false);
    }
  }, [token, selectedRoleId]);

  useEffect(() => {
    void fetchSnapshot();
  }, [fetchSnapshot]);

  useEffect(() => {
    if (!snapshot) return;
    const perms = new Set<PermissionKey>();
    for (const rp of snapshot.role_permissions) {
      if (rp.roleId === selectedRoleId) perms.add(rp.permissionKey);
    }
    setRolePermDraft(perms);
  }, [snapshot, selectedRoleId]);

  const selectedRole = useMemo(
    () => snapshot?.roles.find((r) => r.id === selectedRoleId),
    [snapshot, selectedRoleId],
  );

  const assignedUsersForRole = useMemo(
    () => snapshot?.users.filter((u) => u.primaryRoleId === selectedRoleId) || [],
    [snapshot, selectedRoleId],
  );

  const knownBranchIds = useMemo(() => new Set(branches.map((b) => b.id)), [branches]);

  const handleToggleCell = (key: PermissionKey) => {
    if (!canEditPerms || selectedRole?.isSuperAdmin) return;
    setRolePermDraft((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleToggleRow = (moduleKey: (typeof RBAC_MODULES)[number]['key']) => {
    if (!canEditPerms || selectedRole?.isSuperAdmin) return;
    const keys = RBAC_ACTIONS.map((a) => permKey(moduleKey, a.key));
    const allOn = keys.every((k) => rolePermDraft.has(k));
    setRolePermDraft((prev) => {
      const next = new Set(prev);
      for (const k of keys) {
        if (allOn) next.delete(k);
        else next.add(k);
      }
      return next;
    });
  };

  const handleToggleColumn = (actionKey: (typeof RBAC_ACTIONS)[number]['key']) => {
    if (!canEditPerms || selectedRole?.isSuperAdmin) return;
    const keys = RBAC_MODULES.map((m) => permKey(m.key, actionKey));
    const allOn = keys.every((k) => rolePermDraft.has(k));
    setRolePermDraft((prev) => {
      const next = new Set(prev);
      for (const k of keys) {
        if (allOn) next.delete(k);
        else next.add(k);
      }
      return next;
    });
  };

  const handleSaveRolePerms = async () => {
    if (!selectedRole) return;
    const permsList = Array.from(rolePermDraft);
    setBusy(true);
    try {
      const res = await fetch(
        `/api/rbac/roles/${encodeURIComponent(selectedRole.id)}/permissions`,
        {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ permissions: permsList }),
        },
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify('err', json.error || 'Failed to save role permissions.');
        return;
      }
      void persistRolePermissionsToCloud(selectedRole.id, permsList);
      notify(
        'ok',
        `Saved permissions for "${selectedRole.name}" and synced to cloud. Staff sessions updated live.`,
      );
      await fetchSnapshot();
      onRefreshSession();
    } finally {
      setBusy(false);
    }
  };

  const handleCreateRole = async () => {
    if (!newRoleName.trim()) return;
    const initialPermissions: PermissionKey[] = ['dashboard:view', 'notifications:view'];
    setBusy(true);
    try {
      const res = await fetch('/api/rbac/roles', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          name: newRoleName.trim(),
          description: newRoleDesc.trim(),
          restaurantId: session.isSuperAdmin ? 'global' : session.user.restaurantId,
          permissions: initialPermissions,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify('err', json.error || 'Failed to create role.');
        return;
      }
      if (json.role) {
        void persistRoleToCloud(json.role);
        void persistRolePermissionsToCloud(json.role.id, initialPermissions);
      }
      setShowCreateRole(false);
      setNewRoleName('');
      setNewRoleDesc('');
      setSelectedRoleId(json.role.id);
      notify('ok', `Created custom role "${json.role.name}" and saved to cloud.`);
      await fetchSnapshot();
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteRole = async (roleId: string, roleName: string) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/rbac/roles/${encodeURIComponent(roleId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify('err', json.error || 'Failed to delete role.');
        return;
      }
      void deleteRoleFromCloud(roleId);
      setSelectedRoleId('role-manager');
      notify('ok', `Deleted role "${roleName}".`);
      await fetchSnapshot();
    } finally {
      setBusy(false);
    }
  };

  const handleChangeUserRole = async (user: RbacUser, primaryRoleId: string) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/rbac/users/${encodeURIComponent(user.id)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ primaryRoleId }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify('err', json.error || 'Failed to assign role.');
        return;
      }
      void persistUserRoleToCloud(restaurantId, user.id, primaryRoleId, user.branchIds || []);
      const nextRoleName = snapshot?.roles.find((r) => r.id === primaryRoleId)?.name || 'role';
      notify('ok', `Assigned ${user.name} to ${nextRoleName}.`);
      await fetchSnapshot();
      onRefreshSession();
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateUserBranches = async (user: RbacUser, nextBranchIds: string[]) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/rbac/users/${encodeURIComponent(user.id)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ branchIds: nextBranchIds }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify('err', json.error || 'Failed to update branch access.');
        return;
      }
      void persistBranchAccessToCloud(restaurantId, user.id, nextBranchIds);
      void persistUserRoleToCloud(restaurantId, user.id, user.primaryRoleId, nextBranchIds);
      const label =
        nextBranchIds.length === 0
          ? 'all branches'
          : `${nextBranchIds.length} branch${nextBranchIds.length === 1 ? '' : 'es'}`;
      notify('ok', `Updated ${user.name}'s access to ${label}.`);
      await fetchSnapshot();
      onRefreshSession();
    } finally {
      setBusy(false);
    }
  };

  const toggleUserBranch = (user: RbacUser, branchId: string) => {
    const current = (user.branchIds || []).filter((id) => knownBranchIds.has(id));
    const exists = current.includes(branchId);
    const next = exists ? current.filter((id) => id !== branchId) : [...current, branchId];
    void handleUpdateUserBranches(user, next);
  };

  const openCredModal = (user: RbacUser) => {
    setCredModalUser(user);
    setCredUsername(user.username);
    setCredPassword('');
    setCredMustChange(false);
    setCredError('');
  };

  const handleSaveCredentials = async () => {
    if (!credModalUser) return;
    const cleanUsername = credUsername.trim();
    const cleanPass = credPassword.trim();
    if (cleanUsername.length < 3 || cleanUsername.length > 32) {
      setCredError('Username must be between 3 and 32 characters.');
      return;
    }
    if (cleanPass && cleanPass.length < 8) {
      setCredError('New password must be at least 8 characters long.');
      return;
    }
    if (cleanUsername === credModalUser.username && !cleanPass) {
      setCredError('Enter a new username or password to update.');
      return;
    }

    setBusy(true);
    setCredError('');
    try {
      if (cleanUsername !== credModalUser.username) {
        const res = await fetch(`/api/rbac/users/${encodeURIComponent(credModalUser.id)}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ username: cleanUsername }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          setCredError(json.error || 'Could not update username.');
          return;
        }
      }

      if (cleanPass) {
        const res = await fetch(
          `/api/rbac/users/${encodeURIComponent(credModalUser.id)}/password`,
          {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              newPassword: cleanPass,
              mustChangePassword: credMustChange,
            }),
          },
        );
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          setCredError(json.error || 'Could not update password.');
          return;
        }
      }

      notify(
        'ok',
        cleanPass
          ? `Updated login credentials for ${credModalUser.name}.`
          : `Updated username to @${cleanUsername} for ${credModalUser.name}.`,
      );
      setCredModalUser(null);
      setCredPassword('');
      await fetchSnapshot();
      onRefreshSession();
    } finally {
      setBusy(false);
    }
  };

  if (loading && !snapshot) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
        Loading role templates &amp; permissions...
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <KeyRound className="w-5 h-5 text-violet-600 mt-0.5 shrink-0" />
          <div>
            <h2 className="text-base font-semibold text-slate-900">Role Permissions</h2>
            <p className="text-xs text-slate-500">
              Configure module access, branch restrictions, and staff login passwords. Changes save to Cloud Firestore and apply live across active sessions.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenFullPermissionCenter}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-200 bg-white text-slate-800 rounded-lg hover:bg-slate-50 whitespace-nowrap"
          >
            <ShieldCheck className="w-3.5 h-3.5" /> Full Audit &amp; Users
          </button>
          {canCreateRoles && (
            <button
              type="button"
              onClick={() => setShowCreateRole(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-violet-600 text-white rounded-lg hover:bg-violet-700 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" /> New Custom Role
            </button>
          )}
        </div>
      </div>

      {banner && (
        <div
          className={`px-4 py-2.5 rounded-xl text-xs font-medium border ${
            banner.kind === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          {banner.text}
        </div>
      )}

      {snapshot && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* Role List */}
          <div className="xl:col-span-4 bg-white border border-slate-200 rounded-xl p-4 space-y-2">
            <h3 className="text-sm font-semibold text-slate-900 mb-2">
              Roles ({snapshot.roles.length})
            </h3>
            <div className="space-y-1.5">
              {snapshot.roles.map((r) => {
                const permCount = r.isSuperAdmin
                  ? RBAC_MODULES.length * RBAC_ACTIONS.length
                  : snapshot.role_permissions.filter((rp) => rp.roleId === r.id).length;
                const userCount = snapshot.users.filter((u) => u.primaryRoleId === r.id).length;
                const isSelected = r.id === selectedRoleId;
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setSelectedRoleId(r.id)}
                    className={`w-full text-left p-3 rounded-xl border transition-colors ${
                      isSelected
                        ? 'bg-violet-50 border-violet-300'
                        : 'bg-white border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-slate-900">{r.name}</span>
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-600">
                        {r.isSuperAdmin ? 'Full Access' : r.isSystem ? 'Default' : 'Custom'}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-0.5 line-clamp-2">
                      {r.description || 'Custom staff role'}
                    </p>
                    <div className="flex items-center justify-between text-[11px] mt-1.5 font-mono tabular-nums">
                      <span className="text-violet-700">{permCount} permissions</span>
                      <span className="text-slate-500">{userCount} user{userCount === 1 ? '' : 's'}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Role Permission Matrix */}
          <div className="xl:col-span-8 space-y-5">
            {selectedRole && (
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-slate-100 pb-3">
                  <div>
                    <h3 className="text-base font-bold text-slate-900">{selectedRole.name}</h3>
                    <p className="text-xs text-slate-500">
                      {selectedRole.isSuperAdmin
                        ? 'Admin always retains full system-wide access across every module and branch.'
                        : `${selectedRole.description || 'Configure module actions below'} · ${assignedUsersForRole.length} assigned user(s)`}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {!selectedRole.isSystem && canDeleteRoles && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDeleteRole(selectedRole.id, selectedRole.name)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg border border-rose-200 text-rose-700 hover:bg-rose-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" /> Delete Role
                      </button>
                    )}
                    {canEditPerms && !selectedRole.isSuperAdmin && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleSaveRolePerms()}
                        className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-lg bg-violet-600 text-white hover:bg-violet-700 disabled:opacity-60"
                      >
                        <Save className="w-3.5 h-3.5" /> Save Role Permissions
                      </button>
                    )}
                  </div>
                </div>

                <div className="overflow-x-auto border border-slate-200 rounded-xl">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="py-2.5 px-3 text-left font-semibold">Module</th>
                        {RBAC_ACTIONS.map((a) => (
                          <th key={a.key} className="py-2.5 px-2 text-center font-semibold">
                            <button
                              type="button"
                              disabled={!canEditPerms || selectedRole.isSuperAdmin}
                              onClick={() => handleToggleColumn(a.key)}
                              title={`Toggle ${a.label} for all modules`}
                              className="hover:text-violet-700 disabled:hover:text-slate-600"
                            >
                              {a.label}
                            </button>
                          </th>
                        ))}
                        <th className="py-2.5 px-2 text-center font-medium text-slate-400">Row</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {RBAC_MODULES.map((mod) => {
                        const rowAllOn =
                          selectedRole.isSuperAdmin ||
                          RBAC_ACTIONS.every((a) => rolePermDraft.has(permKey(mod.key, a.key)));
                        return (
                          <tr key={mod.key} className="hover:bg-slate-50/70">
                            <td className="py-2 px-3 font-medium text-slate-900 whitespace-nowrap">
                              {mod.label}
                              <span className="ml-2 text-[10px] text-slate-400">{mod.group}</span>
                            </td>
                            {RBAC_ACTIONS.map((act) => {
                              const key = permKey(mod.key, act.key);
                              const checked = selectedRole.isSuperAdmin || rolePermDraft.has(key);
                              return (
                                <td key={act.key} className="py-2 px-2 text-center">
                                  <button
                                    type="button"
                                    disabled={!canEditPerms || selectedRole.isSuperAdmin}
                                    onClick={() => handleToggleCell(key)}
                                    title={`${mod.label} → ${act.label}`}
                                    className={`w-6 h-6 rounded-md border inline-flex items-center justify-center transition-colors disabled:opacity-65 ${
                                      checked
                                        ? 'bg-violet-600 border-violet-600 text-white'
                                        : 'bg-white border-slate-300 text-transparent hover:border-violet-400'
                                    }`}
                                  >
                                    <Check className="w-3.5 h-3.5" />
                                  </button>
                                </td>
                              );
                            })}
                            <td className="py-2 px-2 text-center">
                              <button
                                type="button"
                                disabled={!canEditPerms || selectedRole.isSuperAdmin}
                                onClick={() => handleToggleRow(mod.key)}
                                className="text-[10px] font-semibold text-violet-700 hover:underline disabled:opacity-40"
                              >
                                {rowAllOn ? 'Clear' : 'All'}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Quick Staff Role Assignment, Branch Access & Passwords */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Users className="w-4 h-4 text-slate-500" />
                  <h3 className="text-sm font-semibold text-slate-900">
                    Staff Roles, Branch Access &amp; Passwords
                  </h3>
                </div>
                <span className="text-[11px] text-slate-500">
                  {snapshot.users.length} accounts
                </span>
              </div>
              <div className="divide-y divide-slate-100">
                {snapshot.users.map((u) => {
                  const isSuper = u.id === 'usr-super-admin';
                  const selectedBranchIds = (u.branchIds || []).filter((id) =>
                    knownBranchIds.has(id),
                  );
                  const isAllBranches = selectedBranchIds.length === 0;
                  return (
                    <div key={u.id} className="py-3.5 space-y-2.5 text-xs">
                      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-semibold text-slate-900">{u.name}</span>
                          <span className="ml-2 font-mono text-violet-700">@{u.username}</span>
                          {!u.active && (
                            <span className="ml-2 text-[10px] font-semibold text-rose-600">
                              Inactive
                            </span>
                          )}
                          {u.mustChangePassword && (
                            <span className="ml-2 text-[10px] font-medium text-amber-700">
                              Temp password
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <select
                            disabled={!canEditUsers || isSuper || busy}
                            value={u.primaryRoleId}
                            onChange={(e) => void handleChangeUserRole(u, e.target.value)}
                            className="text-xs font-medium border border-slate-200 rounded-lg px-2.5 py-1.5 bg-white disabled:opacity-60 sm:w-44"
                          >
                            {snapshot.roles.map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.name}
                              </option>
                            ))}
                          </select>
                          {canEditUsers && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => openCredModal(u)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border border-slate-200 bg-white text-slate-700 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                            >
                              <Lock className="w-3.5 h-3.5 text-slate-500" /> Password
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Branch Access Restriction Row */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 text-[11px] text-slate-500 mr-1">
                          <Building2 className="w-3 h-3" /> Branches:
                        </span>
                        {isSuper ? (
                          <span className="text-[11px] font-medium text-slate-600">
                            All connected branches (Admin)
                          </span>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={!canEditUsers || busy}
                              onClick={() => void handleUpdateUserBranches(u, [])}
                              className={`px-2 py-1 text-[11px] font-medium rounded-md border transition-colors disabled:opacity-60 ${
                                isAllBranches
                                  ? 'bg-slate-900 border-slate-900 text-white'
                                  : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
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
                                  disabled={!canEditUsers || busy}
                                  onClick={() => toggleUserBranch(u, br.id)}
                                  title={`Toggle access to ${br.name}`}
                                  className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md border transition-colors disabled:opacity-60 ${
                                    active
                                      ? 'bg-violet-50 border-violet-300 text-violet-800'
                                      : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                                  }`}
                                >
                                  {active && <Check className="w-3 h-3" />}
                                  {br.branchCode || br.city}
                                </button>
                              );
                            })}
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Create Custom Role Modal */}
      {showCreateRole && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-slate-900">Create Custom Role</h3>
              <button
                type="button"
                onClick={() => setShowCreateRole(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <input
                value={newRoleName}
                onChange={(e) => setNewRoleName(e.target.value)}
                placeholder="Role name (e.g. Floor Supervisor)"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
              <textarea
                value={newRoleDesc}
                onChange={(e) => setNewRoleDesc(e.target.value)}
                rows={2}
                placeholder="Short description of responsibilities"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreateRole(false)}
                className="px-3.5 py-2 text-xs font-medium border border-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy || !newRoleName.trim()}
                onClick={() => void handleCreateRole()}
                className="px-4 py-2 text-xs font-semibold bg-violet-600 text-white rounded-lg hover:bg-violet-700 disabled:opacity-50"
              >
                Create Role
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Staff Username / Reset Password Modal */}
      {credModalUser && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-lg font-bold text-slate-900">Edit Login &amp; Password</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Update username or reset password for {credModalUser.name}.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCredModalUser(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {credError && (
              <div className="px-3 py-2 rounded-lg text-xs font-medium bg-rose-50 border border-rose-200 text-rose-800">
                {credError}
              </div>
            )}

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Username
                </label>
                <input
                  value={credUsername}
                  onChange={(e) => setCredUsername(e.target.value)}
                  placeholder="username"
                  autoComplete="off"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  New Password (leave blank to keep current)
                </label>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={credPassword}
                  onChange={(e) => setCredPassword(e.target.value)}
                  placeholder="Minimum 8 characters"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
              {credPassword.trim().length > 0 && (
                <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={credMustChange}
                    onChange={(e) => setCredMustChange(e.target.checked)}
                    className="rounded border-slate-300 text-violet-600 focus:ring-violet-500"
                  />
                  Require user to change password on next sign-in
                </label>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setCredModalUser(null)}
                className="px-3.5 py-2 text-xs font-medium border border-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSaveCredentials()}
                className="px-4 py-2 text-xs font-semibold bg-violet-600 text-white rounded-lg hover:bg-violet-700 disabled:opacity-50"
              >
                Save Credentials
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

