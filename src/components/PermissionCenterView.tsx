import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Building2,
  Check,
  Database,
  History,
  KeyRound,
  Lock,
  Plus,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserPlus,
  UserX,
  Users,
} from 'lucide-react';
import type { Restaurant, RestaurantTable } from '../types.ts';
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

interface PermissionCenterViewProps {
  token: string;
  session: EffectiveRbacSession;
  restaurants: Restaurant[];
  tables: RestaurantTable[];
  onRefreshSession: () => void;
}

type TabKey = 'users' | 'roles' | 'branches' | 'audit' | 'schema';

export function PermissionCenterView({
  token,
  session,
  restaurants,
  tables,
  onRefreshSession,
}: PermissionCenterViewProps) {
  const [tab, setTab] = useState<TabKey>('users');
  const [snapshot, setSnapshot] = useState<RbacSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // User selection & overrides draft
  const [selectedUserId, setSelectedUserId] = useState<string>('');
  const [userOverrideDraft, setUserOverrideDraft] = useState<
    Record<PermissionKey, 'allow' | 'deny' | 'inherit'>
  >({} as Record<PermissionKey, 'allow' | 'deny' | 'inherit'>);

  // Create user modal form
  const [showCreateUser, setShowCreateUser] = useState(false);
  const [newUserName, setNewUserName] = useState('');
  const [newUserUsername, setNewUserUsername] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [newUserMustChange, setNewUserMustChange] = useState(true);
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserPhone, setNewUserPhone] = useState('');
  const [newUserRoleId, setNewUserRoleId] = useState('role-waiter');
  const [newUserRestId, setNewUserRestId] = useState(
    restaurants[0]?.restaurantId || 'spice-route-mumbai',
  );

  // Set/Reset Password & Edit Username modal
  const [credModalUser, setCredModalUser] = useState<RbacUser | null>(null);
  const [editUsernameDraft, setEditUsernameDraft] = useState('');
  const [resetPasswordDraft, setResetPasswordDraft] = useState('');
  const [resetMustChange, setResetMustChange] = useState(false);

  // Roles tab state
  const [selectedRoleId, setSelectedRoleId] = useState<string>('role-manager');
  const [rolePermDraft, setRolePermDraft] = useState<Set<PermissionKey>>(new Set());
  const [showCreateRole, setShowCreateRole] = useState(false);
  const [newRoleName, setNewRoleName] = useState('');
  const [newRoleDesc, setNewRoleDesc] = useState('');

  // Branch assignment state
  const [branchUserId, setBranchUserId] = useState<string>('');
  const [branchRestId, setBranchRestId] = useState<string>(
    restaurants[0]?.restaurantId || 'spice-route-mumbai',
  );
  const [branchTablesDraft, setBranchTablesDraft] = useState<string[]>([]);

  // Audit filter
  const [auditQuery, setAuditQuery] = useState('');

  const canEditUsers = hasEffectivePermission(session, 'user_management', 'edit');
  const canCreateUsers = hasEffectivePermission(session, 'user_management', 'create');
  const canEditPerms = hasEffectivePermission(session, 'permission_management', 'edit');
  const canCreateRoles = hasEffectivePermission(session, 'permission_management', 'create');
  const canDeleteRoles = hasEffectivePermission(session, 'permission_management', 'delete');
  const canEditBranches = hasEffectivePermission(session, 'branch_management', 'edit');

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
        const err = await res.json().catch(() => ({ error: 'Unable to load permissions.' }));
        notify('err', err.error || 'Failed to load RBAC snapshot.');
        return;
      }
      const data = (await res.json()) as { snapshot: RbacSnapshot };
      setSnapshot(data.snapshot);
      if (!selectedUserId && data.snapshot.users.length > 0) {
        setSelectedUserId(data.snapshot.users[0].id);
      }
      if (!branchUserId && data.snapshot.users.length > 0) {
        setBranchUserId(data.snapshot.users[0].id);
      }
    } catch {
      notify('err', 'Network error loading Permission Management Center.');
    } finally {
      setLoading(false);
    }
  }, [token, selectedUserId, branchUserId]);

  useEffect(() => {
    void fetchSnapshot();
  }, [fetchSnapshot]);

  const selectedUser: RbacUser | undefined = useMemo(
    () => snapshot?.users.find((u) => u.id === selectedUserId) || snapshot?.users[0],
    [snapshot, selectedUserId],
  );

  // Sync user permission draft when selected user or snapshot changes
  useEffect(() => {
    if (!snapshot || !selectedUser) return;
    const draft = {} as Record<PermissionKey, 'allow' | 'deny' | 'inherit'>;
    for (const ov of snapshot.user_permissions) {
      if (ov.userId === selectedUser.id) {
        draft[ov.permissionKey] = ov.effect;
      }
    }
    setUserOverrideDraft(draft);
  }, [snapshot, selectedUser]);

  // Role baseline permissions for selected user
  const selectedUserRolePerms = useMemo(() => {
    if (!snapshot || !selectedUser) return new Set<PermissionKey>();
    const roleIds = new Set(
      snapshot.user_roles.filter((ur) => ur.userId === selectedUser.id).map((ur) => ur.roleId),
    );
    roleIds.add(selectedUser.primaryRoleId);
    const s = new Set<PermissionKey>();
    for (const rp of snapshot.role_permissions) {
      if (roleIds.has(rp.roleId)) s.add(rp.permissionKey);
    }
    return s;
  }, [snapshot, selectedUser]);

  // Sync role permission draft
  useEffect(() => {
    if (!snapshot) return;
    const perms = new Set<PermissionKey>();
    for (const rp of snapshot.role_permissions) {
      if (rp.roleId === selectedRoleId) perms.add(rp.permissionKey);
    }
    setRolePermDraft(perms);
  }, [snapshot, selectedRoleId]);

  // Sync branch assignment draft
  useEffect(() => {
    if (!snapshot || !branchUserId) return;
    const found = snapshot.branch_assignments.find(
      (b) => b.userId === branchUserId && b.restaurantId === branchRestId,
    );
    setBranchTablesDraft(found?.assignedTables || []);
  }, [snapshot, branchUserId, branchRestId]);

  const toggleUserCell = (key: PermissionKey) => {
    if (!canEditPerms) return;
    const fromRole = selectedUserRolePerms.has(key);
    const currentOverride = userOverrideDraft[key] || 'inherit';
    const currentlyEffective =
      currentOverride === 'allow' ? true : currentOverride === 'deny' ? false : fromRole;
    const nextEffective = !currentlyEffective;
    const nextOverride: 'allow' | 'deny' | 'inherit' =
      nextEffective === fromRole ? 'inherit' : nextEffective ? 'allow' : 'deny';
    setUserOverrideDraft((prev) => ({ ...prev, [key]: nextOverride }));
  };

  const handleSaveUserOverrides = async () => {
    if (!selectedUser) return;
    setBusy(true);
    try {
      const overrides = Object.entries(userOverrideDraft).map(([permissionKey, effect]) => ({
        permissionKey,
        effect,
      }));
      const res = await fetch(`/api/rbac/users/${encodeURIComponent(selectedUser.id)}/permissions`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ overrides }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify('err', json.error || 'Failed to save user permissions.');
        return;
      }
      notify('ok', `Saved individual permissions for ${selectedUser.name}. Live UI updated.`);
      await fetchSnapshot();
      onRefreshSession();
    } finally {
      setBusy(false);
    }
  };

  const handleResetUserToRole = async () => {
    if (!selectedUser || !snapshot) return;
    const existing = snapshot.user_permissions.filter((up) => up.userId === selectedUser.id);
    if (existing.length === 0) {
      setUserOverrideDraft({} as Record<PermissionKey, 'allow' | 'deny' | 'inherit'>);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/rbac/users/${encodeURIComponent(selectedUser.id)}/permissions`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          overrides: existing.map((e) => ({ permissionKey: e.permissionKey, effect: 'inherit' })),
        }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        notify('err', json.error || 'Failed to reset overrides.');
        return;
      }
      notify('ok', `Reset ${selectedUser.name} to role template baseline.`);
      await fetchSnapshot();
      onRefreshSession();
    } finally {
      setBusy(false);
    }
  };

  const handleToggleUserActive = async (u: RbacUser) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/rbac/users/${encodeURIComponent(u.id)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ active: !u.active }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify('err', json.error || 'Could not update account status.');
        return;
      }
      notify('ok', `${u.name} is now ${!u.active ? 'active' : 'deactivated'}.`);
      await fetchSnapshot();
      onRefreshSession();
    } finally {
      setBusy(false);
    }
  };

  const handleChangeUserRole = async (u: RbacUser, primaryRoleId: string) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/rbac/users/${encodeURIComponent(u.id)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ primaryRoleId }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify('err', json.error || 'Could not assign role.');
        return;
      }
      notify('ok', `Updated role for ${u.name}.`);
      await fetchSnapshot();
      onRefreshSession();
    } finally {
      setBusy(false);
    }
  };

  const handleCreateUser = async () => {
    if (!newUserName.trim() || !newUserEmail.trim() || !newUserUsername.trim()) {
      notify('err', 'Name, username, email, and initial password are required.');
      return;
    }
    if (newUserPassword.length < 8) {
      notify('err', 'Initial password must be at least 8 characters long.');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/rbac/users', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          name: newUserName.trim(),
          username: newUserUsername.trim().toLowerCase(),
          password: newUserPassword,
          mustChangePassword: newUserMustChange,
          email: newUserEmail.trim(),
          phone: newUserPhone.trim() || undefined,
          restaurantId: newUserRestId,
          branchIds: [newUserRestId],
          primaryRoleId: newUserRoleId,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify('err', json.error || 'Failed to create user.');
        return;
      }
      setShowCreateUser(false);
      setNewUserName('');
      setNewUserUsername('');
      setNewUserPassword('');
      setNewUserMustChange(true);
      setNewUserEmail('');
      setNewUserPhone('');
      setSelectedUserId(json.user.id);
      notify('ok', `Created @${json.user.username} with separate sign-in credentials.`);
      await fetchSnapshot();
    } finally {
      setBusy(false);
    }
  };

  const openCredentialsModal = (u: RbacUser) => {
    setCredModalUser(u);
    setEditUsernameDraft(u.username);
    setResetPasswordDraft('');
    setResetMustChange(false);
  };

  const handleSaveCredentials = async () => {
    if (!credModalUser) return;
    const cleanUsername = editUsernameDraft.trim().toLowerCase();
    const wantsUsernameChange = cleanUsername !== credModalUser.username;
    const wantsPasswordChange = resetPasswordDraft.length > 0;

    if (!wantsUsernameChange && !wantsPasswordChange) {
      setCredModalUser(null);
      return;
    }
    if (wantsPasswordChange && resetPasswordDraft.length < 8) {
      notify('err', 'New password must be at least 8 characters long.');
      return;
    }

    setBusy(true);
    try {
      if (wantsUsernameChange) {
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
          notify('err', json.error || 'Could not update username.');
          return;
        }
      }
      if (wantsPasswordChange) {
        const res = await fetch(
          `/api/rbac/users/${encodeURIComponent(credModalUser.id)}/password`,
          {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              newPassword: resetPasswordDraft,
              mustChangePassword: resetMustChange,
            }),
          },
        );
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          notify('err', json.error || 'Could not set password.');
          return;
        }
      }
      notify('ok', `Updated credentials for ${credModalUser.name} (@${cleanUsername}).`);
      setCredModalUser(null);
      setResetPasswordDraft('');
      await fetchSnapshot();
      onRefreshSession();
    } finally {
      setBusy(false);
    }
  };

  const handleSaveRolePerms = async () => {
    setBusy(true);
    try {
      const res = await fetch(`/api/rbac/roles/${encodeURIComponent(selectedRoleId)}/permissions`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ permissions: Array.from(rolePermDraft) }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify('err', json.error || 'Failed to update role permissions.');
        return;
      }
      notify('ok', `Saved role template permissions. Active users updated live.`);
      await fetchSnapshot();
      onRefreshSession();
    } finally {
      setBusy(false);
    }
  };

  const handleCreateRole = async () => {
    if (!newRoleName.trim()) return;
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
          permissions: ['dashboard:view', 'notifications:view'],
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify('err', json.error || 'Failed to create custom role.');
        return;
      }
      setShowCreateRole(false);
      setNewRoleName('');
      setNewRoleDesc('');
      setSelectedRoleId(json.role.id);
      notify('ok', `Created custom role "${json.role.name}".`);
      await fetchSnapshot();
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteRole = async (roleId: string) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/rbac/roles/${encodeURIComponent(roleId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();
      if (!res.ok) {
        notify('err', json.error || 'Failed to delete role.');
        return;
      }
      setSelectedRoleId('role-manager');
      notify('ok', 'Deleted custom role.');
      await fetchSnapshot();
    } finally {
      setBusy(false);
    }
  };

  const handleSaveBranchAssignment = async () => {
    if (!branchUserId) return;
    setBusy(true);
    try {
      const res = await fetch('/api/rbac/branch-assignments', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          userId: branchUserId,
          restaurantId: branchRestId,
          branchId: branchRestId,
          assignedTables: branchTablesDraft,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify('err', json.error || 'Failed to save branch assignment.');
        return;
      }
      notify('ok', 'Saved branch & table access restrictions.');
      await fetchSnapshot();
      onRefreshSession();
    } finally {
      setBusy(false);
    }
  };

  const selectedRole = snapshot?.roles.find((r) => r.id === selectedRoleId);
  const filteredAudit = useMemo(() => {
    if (!snapshot) return [];
    const q = auditQuery.trim().toLowerCase();
    if (!q) return snapshot.access_audit_logs;
    return snapshot.access_audit_logs.filter(
      (l) =>
        l.summary.toLowerCase().includes(q) ||
        l.actorEmail.toLowerCase().includes(q) ||
        l.action.toLowerCase().includes(q),
    );
  }, [snapshot, auditQuery]);

  if (loading && !snapshot) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
        Loading Permission Management Center...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-6 h-6 text-violet-600" />
            <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
              Permission Management Center
            </h1>
          </div>
          <p className="text-sm text-slate-500 mt-0.5">
            Dynamic RBAC with 21 modules × 6 CRUD+ controls, role templates, user overrides &amp; server-side enforcement
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canCreateUsers && (
            <button
              type="button"
              onClick={() => setShowCreateUser(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-violet-600 text-white hover:bg-violet-700"
            >
              <UserPlus className="w-3.5 h-3.5" /> Create User
            </button>
          )}
          {canCreateRoles && (
            <button
              type="button"
              onClick={() => setShowCreateRole(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-200 bg-white text-slate-800 hover:bg-slate-50"
            >
              <Plus className="w-3.5 h-3.5" /> Custom Role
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

      {/* Tabs */}
      <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-xl overflow-x-auto">
        {(
          [
            { key: 'users', label: 'Users & Matrix', icon: Users },
            { key: 'roles', label: 'Roles & Templates', icon: KeyRound },
            { key: 'branches', label: 'Branch & Table Access', icon: Building2 },
            { key: 'audit', label: 'Access History', icon: History },
            { key: 'schema', label: 'Schema Tables', icon: Database },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                tab === t.key ? 'bg-white text-violet-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: USERS & PERMISSION MATRIX */}
      {tab === 'users' && snapshot && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* User List */}
          <div className="xl:col-span-4 bg-white border border-slate-200 rounded-xl p-4 space-y-2.5">
            <h2 className="text-sm font-semibold text-slate-900">
              Authorized Users ({snapshot.users.length})
            </h2>
            <div className="space-y-1.5 max-h-[640px] overflow-y-auto pr-1">
              {snapshot.users.map((u) => {
                const roleName =
                  snapshot.roles.find((r) => r.id === u.primaryRoleId)?.name || 'Custom';
                const overrideCount = snapshot.user_permissions.filter(
                  (up) => up.userId === u.id,
                ).length;
                const selected = selectedUser?.id === u.id;
                return (
                  <button
                    key={u.id}
                    type="button"
                    onClick={() => setSelectedUserId(u.id)}
                    className={`w-full text-left rounded-xl p-3 border transition-colors ${
                      selected
                        ? 'bg-violet-50 border-violet-300'
                        : 'bg-white border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-900 truncate">{u.name}</p>
                        <p className="text-[11px] font-mono text-violet-700 truncate">@{u.username}</p>
                        <p className="text-[11px] text-slate-500 truncate">{u.email}</p>
                      </div>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0 ${
                          u.active
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-rose-100 text-rose-800'
                        }`}
                      >
                        {u.active ? 'Active' : 'Inactive'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px] mt-1.5">
                      <span className="font-medium text-slate-700">{roleName}</span>
                      <div className="flex items-center gap-2">
                        <span
                          className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                            !u.hasPassword
                              ? 'bg-amber-100 text-amber-800'
                              : u.mustChangePassword
                                ? 'bg-sky-100 text-sky-800'
                                : 'bg-emerald-50 text-emerald-700'
                          }`}
                        >
                          {!u.hasPassword
                            ? 'No password'
                            : u.mustChangePassword
                              ? 'Temp password'
                              : 'Password set'}
                        </span>
                        {overrideCount > 0 && (
                          <span className="text-amber-700 font-mono">
                            {overrideCount} ovr
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Selected User Details + Matrix */}
          <div className="xl:col-span-8 bg-white border border-slate-200 rounded-xl p-5 space-y-5">
            {selectedUser ? (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 pb-4 border-b border-slate-100">
                  <div>
                    <p className="text-[11px] text-slate-500">User Name</p>
                    <p className="text-sm font-bold text-slate-900">{selectedUser.name}</p>
                    <p className="text-xs font-mono text-violet-700 mt-0.5">@{selectedUser.username}</p>
                  </div>
                  <div className="lg:col-span-2 min-w-0">
                    <p className="text-[11px] text-slate-500">Email &amp; Sign-In</p>
                    <p className="text-sm font-medium text-slate-900 truncate">{selectedUser.email}</p>
                    {canEditUsers && (
                      <button
                        type="button"
                        onClick={() => openCredentialsModal(selectedUser)}
                        className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold text-violet-700 hover:underline"
                      >
                        <Lock className="w-3 h-3" />
                        {selectedUser.hasPassword ? 'Edit Username / Reset Password' : 'Set Password'}
                      </button>
                    )}
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500 mb-1">Assigned Role</p>
                    <select
                      disabled={!canEditUsers || selectedUser.id === 'usr-super-admin'}
                      value={selectedUser.primaryRoleId}
                      onChange={(e) => void handleChangeUserRole(selectedUser, e.target.value)}
                      className="w-full text-xs font-medium border border-slate-200 rounded-lg px-2 py-1.5 bg-white disabled:opacity-60"
                    >
                      {snapshot.roles.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500 mb-1">Account Status</p>
                    <button
                      type="button"
                      disabled={!canEditUsers || selectedUser.id === 'usr-super-admin' || busy}
                      onClick={() => void handleToggleUserActive(selectedUser)}
                      className={`w-full inline-flex items-center justify-center gap-1 py-1.5 text-xs font-semibold rounded-lg border disabled:opacity-50 ${
                        selectedUser.active
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                          : 'bg-rose-50 border-rose-200 text-rose-800 hover:bg-rose-100'
                      }`}
                    >
                      {selectedUser.active ? (
                        <>
                          <UserCheck className="w-3.5 h-3.5" /> Active
                        </>
                      ) : (
                        <>
                          <UserX className="w-3.5 h-3.5" /> Inactive
                        </>
                      )}
                    </button>
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-3 text-slate-600">
                    <span>
                      Branch:{' '}
                      <span className="font-semibold text-slate-900">
                        {selectedUser.restaurantId === 'global'
                          ? 'All Restaurants (Global)'
                          : restaurants.find((r) => r.restaurantId === selectedUser.restaurantId)
                              ?.name || selectedUser.restaurantId}
                      </span>
                    </span>
                    <span className="text-violet-700">● Inherited from role</span>
                    <span className="text-emerald-700">● Explicit Allow</span>
                    <span className="text-rose-700">● Explicit Deny</span>
                  </div>
                  {canEditPerms && (
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleResetUserToRole()}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50"
                      >
                        <RotateCcw className="w-3.5 h-3.5" /> Reset to Role
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleSaveUserOverrides()}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-violet-600 text-white font-semibold hover:bg-violet-700"
                      >
                        <Save className="w-3.5 h-3.5" /> Save Permissions
                      </button>
                    </div>
                  )}
                </div>

                <div className="overflow-x-auto border border-slate-200 rounded-xl">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="py-2.5 px-3 text-left font-semibold">Module</th>
                        {RBAC_ACTIONS.map((a) => (
                          <th key={a.key} className="py-2.5 px-2 text-center font-semibold">
                            {a.label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {RBAC_MODULES.map((mod) => (
                        <tr key={mod.key} className="hover:bg-slate-50/70">
                          <td className="py-2 px-3 font-medium text-slate-900 whitespace-nowrap">
                            {mod.label}
                            <span className="ml-2 text-[10px] text-slate-400">{mod.group}</span>
                          </td>
                          {RBAC_ACTIONS.map((act) => {
                            const key = permKey(mod.key, act.key);
                            const fromRole = selectedUserRolePerms.has(key);
                            const ov = userOverrideDraft[key] || 'inherit';
                            const effective =
                              selectedUser.id === 'usr-super-admin'
                                ? true
                                : ov === 'allow'
                                  ? true
                                  : ov === 'deny'
                                    ? false
                                    : fromRole;
                            return (
                              <td key={act.key} className="py-2 px-2 text-center">
                                <button
                                  type="button"
                                  disabled={!canEditPerms || selectedUser.id === 'usr-super-admin'}
                                  onClick={() => toggleUserCell(key)}
                                  title={`${mod.label} → ${act.label} (${ov === 'inherit' ? 'role template' : `override: ${ov}`})`}
                                  className={`w-6 h-6 rounded-md border inline-flex items-center justify-center transition-colors disabled:opacity-70 ${
                                    ov === 'allow'
                                      ? 'bg-emerald-600 border-emerald-600 text-white'
                                      : ov === 'deny'
                                        ? 'bg-rose-50 border-rose-400 text-rose-600'
                                        : effective
                                          ? 'bg-violet-600 border-violet-600 text-white'
                                          : 'bg-white border-slate-300 text-transparent'
                                  }`}
                                >
                                  {ov === 'deny' ? '×' : <Check className="w-3.5 h-3.5" />}
                                </button>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <p className="text-sm text-slate-500 py-8 text-center">Select a user to edit permissions.</p>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: ROLES & TEMPLATES */}
      {tab === 'roles' && snapshot && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          <div className="xl:col-span-4 bg-white border border-slate-200 rounded-xl p-4 space-y-2">
            <h2 className="text-sm font-semibold text-slate-900">
              Role Templates ({snapshot.roles.length})
            </h2>
            {snapshot.roles.map((r) => {
              const count = snapshot.role_permissions.filter((rp) => rp.roleId === r.id).length;
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setSelectedRoleId(r.id)}
                  className={`w-full text-left p-3 rounded-xl border transition-colors ${
                    selectedRoleId === r.id
                      ? 'bg-violet-50 border-violet-300'
                      : 'bg-white border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-slate-900">{r.name}</span>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-100 text-slate-600">
                      {r.isSystem ? 'Template' : 'Custom'}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 mt-0.5 line-clamp-2">{r.description}</p>
                  <p className="text-[11px] text-violet-700 font-mono mt-1">{count} permissions</p>
                </button>
              );
            })}
          </div>

          <div className="xl:col-span-8 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            {selectedRole && (
              <>
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-slate-100 pb-3">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">{selectedRole.name}</h2>
                    <p className="text-xs text-slate-500">{selectedRole.description}</p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {!selectedRole.isSystem && canDeleteRoles && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDeleteRole(selectedRole.id)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg border border-rose-200 text-rose-700 hover:bg-rose-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" /> Delete
                      </button>
                    )}
                    {canEditPerms && !selectedRole.isSuperAdmin && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleSaveRolePerms()}
                        className="inline-flex items-center gap-1 px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-violet-600 text-white hover:bg-violet-700"
                      >
                        <Save className="w-3.5 h-3.5" /> Save Role Matrix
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
                            {a.label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {RBAC_MODULES.map((mod) => (
                        <tr key={mod.key} className="hover:bg-slate-50/70">
                          <td className="py-2 px-3 font-medium text-slate-900 whitespace-nowrap">
                            {mod.label}
                          </td>
                          {RBAC_ACTIONS.map((act) => {
                            const key = permKey(mod.key, act.key);
                            const checked = selectedRole.isSuperAdmin || rolePermDraft.has(key);
                            return (
                              <td key={act.key} className="py-2 px-2 text-center">
                                <button
                                  type="button"
                                  disabled={!canEditPerms || selectedRole.isSuperAdmin}
                                  onClick={() =>
                                    setRolePermDraft((prev) => {
                                      const next = new Set(prev);
                                      if (next.has(key)) next.delete(key);
                                      else next.add(key);
                                      return next;
                                    })
                                  }
                                  className={`w-6 h-6 rounded-md border inline-flex items-center justify-center transition-colors disabled:opacity-65 ${
                                    checked
                                      ? 'bg-violet-600 border-violet-600 text-white'
                                      : 'bg-white border-slate-300 text-transparent'
                                  }`}
                                >
                                  <Check className="w-3.5 h-3.5" />
                                </button>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: BRANCH & TABLE ACCESS */}
      {tab === 'branches' && snapshot && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-5 max-w-3xl">
          <div>
            <h2 className="text-base font-bold text-slate-900">Branch &amp; Table Scope Restrictions</h2>
            <p className="text-xs text-slate-500">
              Restrict waiters to assigned tables and branch staff to authorized restaurants only.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">User</label>
              <select
                value={branchUserId}
                onChange={(e) => setBranchUserId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
              >
                {snapshot.users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} ({u.email})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Authorized Restaurant / Branch</label>
              <select
                value={branchRestId}
                onChange={(e) => setBranchRestId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
              >
                {restaurants.map((r) => (
                  <option key={r.restaurantId} value={r.restaurantId}>
                    {r.name} ({r.city})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <p className="text-xs font-semibold text-slate-700 mb-2">
              Permitted Tables (leave empty to allow all tables in branch)
            </p>
            <div className="flex flex-wrap gap-2">
              {tables.map((t) => {
                const picked = branchTablesDraft.includes(t.tableNumber);
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() =>
                      setBranchTablesDraft((prev) =>
                        picked ? prev.filter((x) => x !== t.tableNumber) : [...prev, t.tableNumber],
                      )
                    }
                    className={`px-3 py-1.5 rounded-lg border text-xs font-mono font-semibold ${
                      picked
                        ? 'bg-violet-600 text-white border-violet-600'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    T-{t.tableNumber}
                  </button>
                );
              })}
            </div>
          </div>

          {canEditBranches && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSaveBranchAssignment()}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-violet-600 text-white hover:bg-violet-700"
            >
              <Save className="w-3.5 h-3.5" /> Save Branch &amp; Table Scope
            </button>
          )}
        </div>
      )}

      {/* TAB 4: ACCESS HISTORY */}
      {tab === 'audit' && snapshot && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900">Access Audit History</h2>
              <p className="text-xs text-slate-500">
                Immutable log of permission edits, role assignments, account changes &amp; blocked access attempts
              </p>
            </div>
            <input
              value={auditQuery}
              onChange={(e) => setAuditQuery(e.target.value)}
              placeholder="Search actor, action, summary..."
              className="px-3 py-2 text-xs border border-slate-200 rounded-lg sm:w-64"
            />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 text-left">
                  <th className="py-2 pr-3 font-medium">Time</th>
                  <th className="py-2 px-2 font-medium">Actor</th>
                  <th className="py-2 px-2 font-medium">Event</th>
                  <th className="py-2 pl-2 font-medium">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredAudit.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 pr-3 font-mono text-slate-500 whitespace-nowrap">
                      {new Date(log.createdAtMs).toLocaleString()}
                    </td>
                    <td className="py-2.5 px-2 whitespace-nowrap">
                      <span className="font-semibold text-slate-900">{log.actorRole}</span>
                      <span className="block text-[11px] text-slate-500">{log.actorEmail}</span>
                    </td>
                    <td className="py-2.5 px-2 whitespace-nowrap">
                      <span
                        className={`font-mono font-semibold px-2 py-0.5 rounded ${
                          log.action === 'access_denied'
                            ? 'bg-rose-100 text-rose-800'
                            : 'bg-violet-100 text-violet-800'
                        }`}
                      >
                        {log.action}
                      </span>
                    </td>
                    <td className="py-2.5 pl-2 text-slate-700">{log.summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 5: NORMALIZED SCHEMA TABLES */}
      {tab === 'schema' && snapshot && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[
            { name: 'users', rows: snapshot.users.length, desc: 'User profiles, restaurant scope & active status' },
            { name: 'roles', rows: snapshot.roles.length, desc: '8 default templates + custom roles' },
            { name: 'permissions', rows: snapshot.permissions.length, desc: '21 modules × 6 CRUD+ actions' },
            { name: 'role_permissions', rows: snapshot.role_permissions.length, desc: 'Role-to-permission baseline mappings' },
            { name: 'user_permissions', rows: snapshot.user_permissions.length, desc: 'Individual Allow / Deny overrides' },
            { name: 'user_roles', rows: snapshot.user_roles.length, desc: 'User-to-role assignments' },
            { name: 'branch_assignments', rows: snapshot.branch_assignments.length, desc: 'Branch & waiter table restrictions' },
            { name: 'access_audit_logs', rows: snapshot.access_audit_logs.length, desc: 'Immutable permission change & denial log' },
          ].map((tbl) => (
            <div key={tbl.name} className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-mono text-sm font-bold text-violet-700">{tbl.name}</span>
                <span className="text-xs font-mono font-bold text-slate-900 bg-slate-100 px-2 py-0.5 rounded">
                  {tbl.rows}
                </span>
              </div>
              <p className="text-xs text-slate-500">{tbl.desc}</p>
            </div>
          ))}
        </div>
      )}

      {/* Create User Modal */}
      {showCreateUser && snapshot && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4">
            <h3 className="text-lg font-bold text-slate-900">Create New User</h3>
            <div className="space-y-3">
              <input
                value={newUserName}
                onChange={(e) => setNewUserName(e.target.value)}
                placeholder="Full Name"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
              <input
                value={newUserUsername}
                onChange={(e) => setNewUserUsername(e.target.value.toLowerCase().replace(/[^a-z0-9._-]/g, ''))}
                placeholder="Unique username (e.g. rahul.waiter)"
                autoCapitalize="none"
                spellCheck={false}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
              />
              <input
                type="password"
                autoComplete="new-password"
                value={newUserPassword}
                onChange={(e) => setNewUserPassword(e.target.value)}
                placeholder="Initial password (min 8 characters)"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
              <label className="flex items-center gap-2 text-xs text-slate-600">
                <input
                  type="checkbox"
                  checked={newUserMustChange}
                  onChange={(e) => setNewUserMustChange(e.target.checked)}
                />
                Require user to change password on next sign-in
              </label>
              <input
                type="email"
                value={newUserEmail}
                onChange={(e) => setNewUserEmail(e.target.value)}
                placeholder="Email address"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
              <input
                value={newUserPhone}
                onChange={(e) => setNewUserPhone(e.target.value)}
                placeholder="Phone (optional)"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
              <select
                value={newUserRoleId}
                onChange={(e) => setNewUserRoleId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
              >
                {snapshot.roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
              <select
                value={newUserRestId}
                onChange={(e) => setNewUserRestId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
              >
                {restaurants.map((r) => (
                  <option key={r.restaurantId} value={r.restaurantId}>
                    {r.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreateUser(false)}
                className="px-3.5 py-2 text-xs font-medium border border-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleCreateUser()}
                className="px-4 py-2 text-xs font-semibold bg-violet-600 text-white rounded-lg hover:bg-violet-700"
              >
                Create User
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Set / Reset User Credentials Modal */}
      {credModalUser && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4">
            <div>
              <h3 className="text-lg font-bold text-slate-900">Manage Login Credentials</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Assign a separate username and password for {credModalUser.name}.
              </p>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Username</label>
                <input
                  value={editUsernameDraft}
                  onChange={(e) =>
                    setEditUsernameDraft(e.target.value.toLowerCase().replace(/[^a-z0-9._-]/g, ''))
                  }
                  autoCapitalize="none"
                  spellCheck={false}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {credModalUser.hasPassword
                    ? 'New Password (leave blank to keep current)'
                    : 'Set Password (min 8 characters)'}
                </label>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={resetPasswordDraft}
                  onChange={(e) => setResetPasswordDraft(e.target.value)}
                  placeholder="At least 8 characters"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
              {resetPasswordDraft.length > 0 && (
                <label className="flex items-center gap-2 text-xs text-slate-600">
                  <input
                    type="checkbox"
                    checked={resetMustChange}
                    onChange={(e) => setResetMustChange(e.target.checked)}
                  />
                  Require user to change password on next sign-in
                </label>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-2">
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
                className="px-4 py-2 text-xs font-semibold bg-violet-600 text-white rounded-lg hover:bg-violet-700"
              >
                Save Credentials
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create Custom Role Modal */}
      {showCreateRole && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4">
            <h3 className="text-lg font-bold text-slate-900">Create Custom Role</h3>
            <div className="space-y-3">
              <input
                value={newRoleName}
                onChange={(e) => setNewRoleName(e.target.value)}
                placeholder="Role name (e.g. Shift Supervisor)"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
              <textarea
                value={newRoleDesc}
                onChange={(e) => setNewRoleDesc(e.target.value)}
                placeholder="Short description of responsibilities"
                rows={3}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreateRole(false)}
                className="px-3.5 py-2 text-xs font-medium border border-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleCreateRole()}
                className="px-4 py-2 text-xs font-semibold bg-violet-600 text-white rounded-lg hover:bg-violet-700"
              >
                Create Role
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
