import crypto from 'crypto';
import {
  RBAC_ACTIONS,
  RBAC_MODULES,
  permKey,
  type AccessAuditLog,
  type BranchAssignment,
  type EffectiveRbacSession,
  type PermissionKey,
  type RbacAction,
  type RbacModuleKey,
  type RbacPermission,
  type RbacRole,
  type RbacSnapshot,
  type RbacUser,
  type RolePermission,
  type UserPermissionOverride,
  type UserRoleAssignment,
} from '../src/lib/rbacCatalog.ts';
import { loadRbacState, saveRbacBundle } from './localDb.ts';

// Signing key strictly server-side: env override or ephemeral CSPRNG secret
const RBAC_SESSION_SECRET =
  process.env.RBAC_SESSION_SECRET?.trim() ||
  process.env.SESSION_SECRET?.trim() ||
  crypto.randomBytes(32).toString('hex');

const allKeys = (): PermissionKey[] => {
  const list: PermissionKey[] = [];
  for (const mod of RBAC_MODULES) {
    for (const act of mod.actions) {
      list.push(permKey(mod.key, act));
    }
  }
  return list;
};

const ALL_PERMISSION_KEYS = allKeys();

function expand(specs: Partial<Record<RbacModuleKey, RbacAction[]>>): PermissionKey[] {
  const out: PermissionKey[] = [];
  for (const [mod, actions] of Object.entries(specs) as [RbacModuleKey, RbacAction[]][]) {
    for (const act of actions) {
      out.push(permKey(mod, act));
    }
  }
  return Array.from(new Set(out));
}

// Normalized 8-table in-memory RBAC repository (mirrors Firestore schema)
const permissionsTable: RbacPermission[] = RBAC_MODULES.flatMap((mod) =>
  mod.actions.map((act) => ({
    id: `${mod.key}_${act}`,
    key: permKey(mod.key, act),
    module: mod.key,
    action: act,
    label: `${mod.label} — ${RBAC_ACTIONS.find((a) => a.key === act)?.label || act}`,
  })),
);

const nowIso = new Date().toISOString();

const rolesTable: RbacRole[] = [
  {
    id: 'role-super-admin',
    name: 'Admin',
    slug: 'admin',
    description: 'Full unrestricted control across all connected branches, menus, inventory, users, and permissions.',
    isSystem: true,
    isSuperAdmin: true,
    restaurantId: 'global',
    createdAt: nowIso,
  },
  {
    id: 'role-owner',
    name: 'Branch Owner',
    slug: 'owner',
    description: 'Full management within assigned branches including staff, menu, and permissions.',
    isSystem: true,
    isSuperAdmin: false,
    restaurantId: 'global',
    createdAt: nowIso,
  },
  {
    id: 'role-manager',
    name: 'Restaurant Manager',
    slug: 'manager',
    description: 'Operations, orders, menu, tables, QR, staff, reports, and controlled user access.',
    isSystem: true,
    isSuperAdmin: false,
    restaurantId: 'global',
    createdAt: nowIso,
  },
  {
    id: 'role-kitchen',
    name: 'Kitchen Staff',
    slug: 'kitchen',
    description: 'Kitchen Display System, order preparation approvals, and inventory viewing.',
    isSystem: true,
    isSuperAdmin: false,
    restaurantId: 'global',
    createdAt: nowIso,
  },
  {
    id: 'role-waiter',
    name: 'Waiter',
    slug: 'waiter',
    description: 'Waiter dashboard, assigned tables, QR view, order creation, and notifications.',
    isSystem: true,
    isSuperAdmin: false,
    restaurantId: 'global',
    createdAt: nowIso,
  },
  {
    id: 'role-cashier',
    name: 'Cashier',
    slug: 'cashier',
    description: 'Billing, payments, invoices, and order viewing.',
    isSystem: true,
    isSuperAdmin: false,
    restaurantId: 'global',
    createdAt: nowIso,
  },
  {
    id: 'role-accountant',
    name: 'Accountant',
    slug: 'accountant',
    description: 'Read/export access to billing, payments, invoices, and reports & analytics.',
    isSystem: true,
    isSuperAdmin: false,
    restaurantId: 'global',
    createdAt: nowIso,
  },
  {
    id: 'role-custom',
    name: 'Custom User',
    slug: 'custom',
    description: 'Minimal baseline template — assign explicit individual permissions as needed.',
    isSystem: true,
    isSuperAdmin: false,
    restaurantId: 'global',
    createdAt: nowIso,
  },
];

const rolePermissionsTable: RolePermission[] = [
  // Admin gets everything
  ...ALL_PERMISSION_KEYS.map((k) => ({ roleId: 'role-super-admin', permissionKey: k })),
  // Restaurant Owner (full restaurant control, no platform-level restaurant deletion)
  ...ALL_PERMISSION_KEYS.filter((k) => k !== 'restaurant_management:delete').map((k) => ({
    roleId: 'role-owner',
    permissionKey: k,
  })),
  // Restaurant Manager
  ...expand({
    dashboard: ['view', 'export'],
    notifications: ['view', 'create', 'edit', 'approve'],
    order_management: ['view', 'create', 'edit', 'approve', 'export'],
    kitchen_display: ['view', 'edit', 'approve'],
    waiter_dashboard: ['view', 'create', 'edit', 'approve'],
    table_management: ['view', 'create', 'edit', 'approve'],
    qr_code_management: ['view', 'create', 'edit', 'export'],
    food_categories: ['view', 'create', 'edit'],
    food_products: ['view', 'create', 'edit'],
    inventory: ['view', 'create', 'edit', 'approve'],
    customer_management: ['view', 'create', 'edit', 'export'],
    billing: ['view', 'create', 'edit', 'export'],
    payments: ['view', 'create', 'approve', 'export'],
    invoices: ['view', 'create', 'export'],
    reports_analytics: ['view', 'export'],
    staff_management: ['view', 'create', 'edit'],
    user_management: ['view', 'create', 'edit'],
    permission_management: ['view'],
    branch_management: ['view'],
    settings: ['view', 'edit'],
  }).map((k) => ({ roleId: 'role-manager', permissionKey: k })),
  // Kitchen Staff
  ...expand({
    kitchen_display: ['view', 'edit', 'approve'],
    order_management: ['view', 'edit', 'approve'],
    inventory: ['view', 'edit'],
    notifications: ['view', 'approve'],
  }).map((k) => ({ roleId: 'role-kitchen', permissionKey: k })),
  // Waiter
  ...expand({
    waiter_dashboard: ['view', 'create', 'edit', 'approve'],
    order_management: ['view', 'create', 'edit'],
    table_management: ['view', 'edit'],
    qr_code_management: ['view'],
    food_products: ['view'],
    notifications: ['view', 'create', 'approve'],
  }).map((k) => ({ roleId: 'role-waiter', permissionKey: k })),
  // Cashier
  ...expand({
    dashboard: ['view'],
    order_management: ['view', 'edit'],
    billing: ['view', 'create', 'edit', 'export'],
    payments: ['view', 'create', 'approve', 'export'],
    invoices: ['view', 'create', 'export'],
    notifications: ['view'],
  }).map((k) => ({ roleId: 'role-cashier', permissionKey: k })),
  // Accountant
  ...expand({
    dashboard: ['view', 'export'],
    billing: ['view', 'export'],
    payments: ['view', 'export'],
    invoices: ['view', 'export'],
    reports_analytics: ['view', 'export'],
    inventory: ['view', 'export'],
  }).map((k) => ({ roleId: 'role-accountant', permissionKey: k })),
  // Custom User (minimal view only)
  ...expand({
    dashboard: ['view'],
    notifications: ['view'],
  }).map((k) => ({ roleId: 'role-custom', permissionKey: k })),
];

const usersTable: RbacUser[] = [
  {
    id: 'usr-super-admin',
    username: 'anas.admin',
    name: 'Anas (Admin)',
    email: 'anasnp992@gmail.com',
    phone: '+91 98470 00001',
    active: true,
    hasPassword: false,
    restaurantId: 'global',
    branchIds: ['br-bandra', 'br-indiranagar', 'br-kochi'],
    primaryRoleId: 'role-super-admin',
    createdAt: nowIso,
    updatedAt: nowIso,
  },
  {
    id: 'usr-owner-kochi',
    username: 'faisal.owner',
    name: 'Faisal Rahman',
    email: 'faisal@spiceroute.in',
    phone: '+91 98470 11223',
    active: true,
    hasPassword: false,
    restaurantId: 'spice-route-mumbai',
    branchIds: ['br-indiranagar'],
    primaryRoleId: 'role-owner',
    createdAt: nowIso,
    updatedAt: nowIso,
  },
  {
    id: 'usr-mgr-kochi',
    username: 'priya.mgr',
    name: 'Priya Nair',
    email: 'priya.mgr@spiceroute.in',
    phone: '+91 98470 44556',
    active: true,
    hasPassword: false,
    restaurantId: 'spice-route-mumbai',
    branchIds: ['br-bandra'],
    primaryRoleId: 'role-manager',
    createdAt: nowIso,
    updatedAt: nowIso,
  },
  {
    id: 'usr-chef-kochi',
    username: 'arjun.chef',
    name: 'Chef Arjun Menon',
    email: 'arjun.chef@spiceroute.in',
    active: true,
    hasPassword: false,
    restaurantId: 'spice-route-mumbai',
    branchIds: ['br-kochi'],
    primaryRoleId: 'role-kitchen',
    createdAt: nowIso,
    updatedAt: nowIso,
  },
  {
    id: 'usr-waiter-ravi',
    username: 'ravi.waiter',
    name: 'Ravi Kumar',
    email: 'ravi.waiter@spiceroute.in',
    active: true,
    hasPassword: false,
    restaurantId: 'spice-route-mumbai',
    branchIds: ['br-bandra'],
    primaryRoleId: 'role-waiter',
    createdAt: nowIso,
    updatedAt: nowIso,
  },
  {
    id: 'usr-cashier-meera',
    username: 'meera.cashier',
    name: 'Meera Iyer',
    email: 'meera.cashier@spiceroute.in',
    active: true,
    hasPassword: false,
    restaurantId: 'spice-route-mumbai',
    branchIds: ['br-bandra'],
    primaryRoleId: 'role-cashier',
    createdAt: nowIso,
    updatedAt: nowIso,
  },
  {
    id: 'usr-acct-zoya',
    username: 'zoya.acct',
    name: 'Zoya Khan',
    email: 'zoya.accounts@spiceroute.in',
    active: true,
    hasPassword: false,
    restaurantId: 'spice-route-mumbai',
    branchIds: ['br-bandra', 'br-indiranagar', 'br-kochi'],
    primaryRoleId: 'role-accountant',
    createdAt: nowIso,
    updatedAt: nowIso,
  },
];

// ---------- Server-Only Credential Store (never serialized to clients) ----------
interface UserCredentialRecord {
  passwordHash: string; // format: `${saltHex}:${scryptHashHex}`
  credentialVersion: number;
  mustChangePassword: boolean;
  updatedAt: string;
}

const userCredentials = new Map<string, UserCredentialRecord>();
const loginFailures = new Map<string, { count: number; lockedUntil: number }>();

const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;
const MIN_PASSWORD_LEN = 8;
const MAX_PASSWORD_LEN = 128;
const MAX_LOGIN_FAILURES = 5;
const LOGIN_LOCKOUT_MS = 60_000;

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidUsername(username: string): boolean {
  return USERNAME_RE.test(normalizeUsername(username));
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPasswordHash(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, hexHash] = parts;
  if (!salt || !hexHash) return false;
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(hexHash, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function safeStringEqual(a: string, b: string): boolean {
  const bufA = crypto.createHash('sha256').update(a).digest();
  const bufB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(bufA, bufB);
}

function getEnvSuperAdminPassword(): string {
  return process.env.ADMIN_PASSWORD?.trim() || process.env.RBAC_SUPER_ADMIN_PASSWORD?.trim() || '';
}

function syncUserPasswordMeta(user: RbacUser): RbacUser {
  const envOverride = user.id === 'usr-super-admin' && getEnvSuperAdminPassword().length > 0;
  const cred = userCredentials.get(user.id);
  return {
    ...user,
    hasPassword: envOverride || Boolean(cred?.passwordHash),
    mustChangePassword: envOverride ? false : Boolean(cred?.mustChangePassword),
    passwordUpdatedAt: cred?.updatedAt || user.passwordUpdatedAt,
  };
}

function getCredentialVersion(userId: string): number {
  return userCredentials.get(userId)?.credentialVersion ?? 0;
}

export function isUsernameTaken(username: string, excludeUserId?: string): boolean {
  const norm = normalizeUsername(username);
  return usersTable.some((u) => u.id !== excludeUserId && u.username.toLowerCase() === norm);
}

export function getUserByUsername(username: string): RbacUser | undefined {
  const norm = normalizeUsername(username);
  return usersTable.find((u) => u.username.toLowerCase() === norm);
}

export function getAuthStatus(): {
  initialized: boolean;
  hasEnvAdminPassword: boolean;
  superAdminUsername: string;
} {
  const admin = usersTable.find((u) => u.id === 'usr-super-admin');
  const hasEnv = getEnvSuperAdminPassword().length > 0;
  const hasClaimed = Boolean(userCredentials.get('usr-super-admin')?.passwordHash);
  return {
    initialized: hasEnv || hasClaimed,
    hasEnvAdminPassword: hasEnv,
    superAdminUsername: admin?.username || 'anas.admin',
  };
}

export function bootstrapSuperAdmin(input: {
  username?: string;
  password: string;
}): { user?: RbacUser; token?: string; session?: EffectiveRbacSession; error?: string; status?: number } {
  const status = getAuthStatus();
  if (status.hasEnvAdminPassword) {
    return { error: 'Admin password is managed by server environment configuration.', status: 409 };
  }
  if (status.initialized) {
    return { error: 'Initial admin setup has already been completed. Please sign in.', status: 409 };
  }
  const admin = usersTable.find((u) => u.id === 'usr-super-admin');
  if (!admin) return { error: 'Admin account not found.', status: 500 };

  if (input.password.length < MIN_PASSWORD_LEN || input.password.length > MAX_PASSWORD_LEN) {
    return { error: `Password must be between ${MIN_PASSWORD_LEN} and ${MAX_PASSWORD_LEN} characters.`, status: 400 };
  }
  if (input.username !== undefined && input.username.trim()) {
    const norm = normalizeUsername(input.username);
    if (!isValidUsername(norm)) {
      return {
        error: 'Username must be 3–32 characters using letters, numbers, dots, underscores, or hyphens.',
        status: 400,
      };
    }
    if (isUsernameTaken(norm, admin.id)) {
      return { error: 'That username is already assigned to another user.', status: 409 };
    }
    admin.username = norm;
  }

  const ts = new Date().toISOString();
  userCredentials.set(admin.id, {
    passwordHash: hashPassword(input.password),
    credentialVersion: 1,
    mustChangePassword: false,
    updatedAt: ts,
  });
  admin.hasPassword = true;
  admin.mustChangePassword = false;
  admin.passwordUpdatedAt = ts;
  admin.updatedAt = ts;

  logAccessAudit({
    actorUserId: admin.id,
    actorEmail: admin.email,
    actorRole: 'Admin',
    restaurantId: 'global',
    action: 'auth.bootstrap',
    targetType: 'user',
    targetId: admin.id,
    summary: `Initial Admin credentials configured for @${admin.username}.`,
  });

  const session = resolveEffectiveSession(admin.id)!;
  const token = issueRbacToken(admin.id);
  return { user: syncUserPasswordMeta(admin), token, session };
}

export function authenticateWithPassword(
  username: string,
  password: string,
  ip: string,
): { token?: string; session?: EffectiveRbacSession; error?: string; status?: number } {
  const norm = normalizeUsername(username);
  const bucketKey = `${ip}:${norm}`;
  const fail = loginFailures.get(bucketKey);
  if (fail && fail.lockedUntil > Date.now()) {
    const waitSec = Math.ceil((fail.lockedUntil - Date.now()) / 1000);
    return { error: `Too many failed sign-in attempts. Try again in ${waitSec}s.`, status: 429 };
  }

  const recordFailure = (summary: string) => {
    const prev = loginFailures.get(bucketKey);
    const nextCount = prev && prev.lockedUntil <= Date.now() ? prev.count + 1 : 1;
    loginFailures.set(bucketKey, {
      count: nextCount,
      lockedUntil: nextCount >= MAX_LOGIN_FAILURES ? Date.now() + LOGIN_LOCKOUT_MS : 0,
    });
    logAccessAudit({
      actorUserId: 'anonymous',
      actorEmail: norm || 'unknown',
      actorRole: 'Unauthenticated',
      restaurantId: 'global',
      action: 'auth.login.failed',
      targetType: 'access_denied',
      targetId: norm || 'unknown',
      summary,
    });
  };

  const user = getUserByUsername(norm);
  if (!user) {
    recordFailure(`Failed sign-in attempt for unknown username "${norm}".`);
    return { error: 'Invalid username or password.', status: 401 };
  }

  let passwordOk = false;
  const envAdminPass = user.id === 'usr-super-admin' ? getEnvSuperAdminPassword() : '';
  if (envAdminPass) {
    // Configured process.env password always overrides any claimed fallback hash
    passwordOk = safeStringEqual(password, envAdminPass);
  } else {
    const cred = userCredentials.get(user.id);
    if (cred?.passwordHash) {
      passwordOk = verifyPasswordHash(password, cred.passwordHash);
    }
  }

  if (!passwordOk) {
    recordFailure(`Invalid password attempt for @${user.username}.`);
    return { error: 'Invalid username or password.', status: 401 };
  }

  if (!user.active) {
    logAccessAudit({
      actorUserId: user.id,
      actorEmail: user.email,
      actorRole: 'Deactivated',
      restaurantId: user.restaurantId,
      action: 'auth.login.blocked',
      targetType: 'access_denied',
      targetId: user.id,
      summary: `Blocked sign-in for deactivated account @${user.username}.`,
    });
    return { error: 'This account is deactivated. Contact your administrator.', status: 403 };
  }

  loginFailures.delete(bucketKey);
  const session = resolveEffectiveSession(user.id)!;
  const token = issueRbacToken(user.id);

  logAccessAudit({
    actorUserId: user.id,
    actorEmail: user.email,
    actorRole: session.roles[0]?.name || 'User',
    restaurantId: user.restaurantId,
    action: 'auth.login.succeeded',
    targetType: 'user',
    targetId: user.id,
    summary: `Signed in with username @${user.username}.`,
  });

  return { token, session };
}

export function adminSetUserPassword(
  actor: EffectiveRbacSession,
  userId: string,
  newPassword: string,
  options?: { mustChangePassword?: boolean },
): { user?: RbacUser; error?: string; status?: number } {
  const user = getUserById(userId);
  if (!user) return { error: 'User not found.', status: 404 };
  if (!actor.isSuperAdmin && !canAccessRestaurant(actor, user.restaurantId)) {
    return { error: 'Forbidden: user belongs to another restaurant.', status: 403 };
  }
  if (user.id === 'usr-super-admin' && !actor.isSuperAdmin) {
    return { error: 'Only Admin can reset the Admin password.', status: 403 };
  }
  if (user.id === 'usr-super-admin' && getEnvSuperAdminPassword()) {
    return {
      error: 'Admin password is controlled by RBAC_SUPER_ADMIN_PASSWORD in server environment.',
      status: 409,
    };
  }
  if (newPassword.length < MIN_PASSWORD_LEN || newPassword.length > MAX_PASSWORD_LEN) {
    return { error: `Password must be between ${MIN_PASSWORD_LEN} and ${MAX_PASSWORD_LEN} characters.`, status: 400 };
  }

  const ts = new Date().toISOString();
  const prevVersion = getCredentialVersion(user.id);
  userCredentials.set(user.id, {
    passwordHash: hashPassword(newPassword),
    credentialVersion: prevVersion + 1,
    mustChangePassword: Boolean(options?.mustChangePassword),
    updatedAt: ts,
  });
  user.hasPassword = true;
  user.mustChangePassword = Boolean(options?.mustChangePassword);
  user.passwordUpdatedAt = ts;
  user.updatedAt = ts;

  logAccessAudit({
    actorUserId: actor.user.id,
    actorEmail: actor.user.email,
    actorRole: actor.roles[0]?.name || 'Admin',
    restaurantId: user.restaurantId,
    action: 'auth.password.reset',
    targetType: 'user',
    targetId: user.id,
    summary: `Updated password for @${user.username} (${options?.mustChangePassword ? 'must change on next sign-in' : 'active immediately'}).`,
  });

  return { user: syncUserPasswordMeta(user) };
}

export function changeOwnPassword(
  actor: EffectiveRbacSession,
  currentPassword: string,
  newPassword: string,
): { token?: string; session?: EffectiveRbacSession; error?: string; status?: number } {
  const user = getUserById(actor.user.id);
  if (!user || !user.active) return { error: 'Active account not found.', status: 403 };
  if (user.id === 'usr-super-admin' && getEnvSuperAdminPassword()) {
    return {
      error: 'Admin password is controlled by RBAC_SUPER_ADMIN_PASSWORD in server environment.',
      status: 409,
    };
  }
  const cred = userCredentials.get(user.id);
  if (!cred?.passwordHash || !verifyPasswordHash(currentPassword, cred.passwordHash)) {
    return { error: 'Current password is incorrect.', status: 401 };
  }
  if (newPassword.length < MIN_PASSWORD_LEN || newPassword.length > MAX_PASSWORD_LEN) {
    return { error: `New password must be between ${MIN_PASSWORD_LEN} and ${MAX_PASSWORD_LEN} characters.`, status: 400 };
  }
  if (verifyPasswordHash(newPassword, cred.passwordHash)) {
    return { error: 'New password must be different from the current password.', status: 400 };
  }

  const ts = new Date().toISOString();
  userCredentials.set(user.id, {
    passwordHash: hashPassword(newPassword),
    credentialVersion: cred.credentialVersion + 1,
    mustChangePassword: false,
    updatedAt: ts,
  });
  user.hasPassword = true;
  user.mustChangePassword = false;
  user.passwordUpdatedAt = ts;
  user.updatedAt = ts;

  logAccessAudit({
    actorUserId: user.id,
    actorEmail: user.email,
    actorRole: actor.roles[0]?.name || 'User',
    restaurantId: user.restaurantId,
    action: 'auth.password.changed',
    targetType: 'user',
    targetId: user.id,
    summary: `User @${user.username} changed their own password.`,
  });

  const session = resolveEffectiveSession(user.id)!;
  const token = issueRbacToken(user.id);
  return { token, session };
}

const userRolesTable: UserRoleAssignment[] = usersTable.map((u) => ({
  userId: u.id,
  roleId: u.primaryRoleId,
  assignedAt: nowIso,
  assignedBy: 'usr-super-admin',
}));

const userPermissionsTable: UserPermissionOverride[] = [
  // Example override: Manager explicitly denied order deletion
  {
    userId: 'usr-mgr-kochi',
    permissionKey: 'order_management:delete',
    effect: 'deny',
    updatedAt: nowIso,
    updatedBy: 'usr-super-admin',
  },
];

const branchAssignmentsTable: BranchAssignment[] = [
  {
    id: 'ba-waiter-ravi',
    userId: 'usr-waiter-ravi',
    restaurantId: 'spice-route-mumbai',
    branchId: 'br-bandra',
    assignedTables: ['01', '02', '03', '04'],
    createdAt: nowIso,
  },
  {
    id: 'ba-chef-arjun',
    userId: 'usr-chef-kochi',
    restaurantId: 'spice-route-mumbai',
    branchId: 'br-kochi',
    assignedTables: [],
    createdAt: nowIso,
  },
  {
    id: 'ba-mgr-priya',
    userId: 'usr-mgr-kochi',
    restaurantId: 'spice-route-mumbai',
    branchId: 'br-bandra',
    assignedTables: [],
    createdAt: nowIso,
  },
];

const accessAuditLogsTable: AccessAuditLog[] = [
  {
    id: 'aal-init-1',
    actorUserId: 'usr-super-admin',
    actorEmail: 'anasnp992@gmail.com',
    actorRole: 'Admin',
    restaurantId: 'global',
    action: 'rbac.initialized',
    targetType: 'role',
    targetId: 'system',
    summary: 'Initialized 8 default role templates and 126 granular module permissions.',
    createdAtMs: Date.now() - 3600_000,
  },
];

// ---------- Local SQLite Persistence for RBAC ----------
function persistRbac(): void {
  saveRbacBundle({
    roles: rolesTable,
    role_permissions: rolePermissionsTable,
    users: usersTable,
    user_credentials: Array.from(userCredentials.entries()),
    user_roles: userRolesTable,
    user_permissions: userPermissionsTable,
    branch_assignments: branchAssignmentsTable,
    access_audit_logs: accessAuditLogsTable.slice(0, 300),
  });
}

function hydrateRbacFromLocalDb(): void {
  const savedRoles = loadRbacState<RbacRole[]>('roles');
  if (Array.isArray(savedRoles) && savedRoles.length > 0) {
    rolesTable.length = 0;
    rolesTable.push(...savedRoles);
  }
  const savedRolePerms = loadRbacState<RolePermission[]>('role_permissions');
  if (Array.isArray(savedRolePerms)) {
    rolePermissionsTable.length = 0;
    rolePermissionsTable.push(...savedRolePerms);
  }
  const savedUsers = loadRbacState<RbacUser[]>('users');
  if (Array.isArray(savedUsers) && savedUsers.length > 0) {
    usersTable.length = 0;
    usersTable.push(...savedUsers);
  }
  const savedCreds = loadRbacState<[string, UserCredentialRecord][]>('user_credentials');
  if (Array.isArray(savedCreds)) {
    userCredentials.clear();
    for (const [uid, rec] of savedCreds) {
      if (
        uid &&
        rec &&
        typeof rec.passwordHash === 'string' &&
        rec.passwordHash.includes(':') &&
        typeof rec.credentialVersion === 'number'
      ) {
        userCredentials.set(uid, rec);
      }
    }
  }
  const savedUserRoles = loadRbacState<UserRoleAssignment[]>('user_roles');
  if (Array.isArray(savedUserRoles)) {
    userRolesTable.length = 0;
    userRolesTable.push(...savedUserRoles);
  }
  const savedUserPerms = loadRbacState<UserPermissionOverride[]>('user_permissions');
  if (Array.isArray(savedUserPerms)) {
    userPermissionsTable.length = 0;
    userPermissionsTable.push(...savedUserPerms);
  }
  const savedBranches = loadRbacState<BranchAssignment[]>('branch_assignments');
  if (Array.isArray(savedBranches)) {
    branchAssignmentsTable.length = 0;
    branchAssignmentsTable.push(...savedBranches);
  }
  const savedLogs = loadRbacState<AccessAuditLog[]>('access_audit_logs');
  if (Array.isArray(savedLogs) && savedLogs.length > 0) {
    accessAuditLogsTable.length = 0;
    accessAuditLogsTable.push(...savedLogs.slice(0, 300));
  }
}

hydrateRbacFromLocalDb();

// ---------- Token Signing & Verification ----------
export function issueRbacToken(userId: string): string {
  const cv = getCredentialVersion(userId);
  const payload = Buffer.from(
    JSON.stringify({ uid: userId, cv, iat: Date.now(), exp: Date.now() + 24 * 60 * 60_000 }),
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', RBAC_SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyRbacToken(token: string | undefined): string | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', RBAC_SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      uid?: string;
      cv?: number;
      exp?: number;
    };
    if (!decoded.uid || (decoded.exp && decoded.exp < Date.now())) return null;
    if (typeof decoded.cv === 'number' && decoded.cv !== getCredentialVersion(decoded.uid)) {
      return null;
    }
    return decoded.uid;
  } catch {
    return null;
  }
}

// ---------- Resolution Engine ----------
export function getUserById(userId: string): RbacUser | undefined {
  return usersTable.find((u) => u.id === userId);
}

export function getUserByEmail(email: string): RbacUser | undefined {
  const normalized = email.trim().toLowerCase();
  return usersTable.find((u) => u.email.toLowerCase() === normalized);
}

export function resolveEffectiveSession(userId: string): EffectiveRbacSession | null {
  const user = getUserById(userId);
  if (!user) return null;

  const assignedRoleIds = new Set(
    userRolesTable.filter((ur) => ur.userId === user.id).map((ur) => ur.roleId),
  );
  assignedRoleIds.add(user.primaryRoleId);
  const roles = rolesTable.filter((r) => assignedRoleIds.has(r.id));
  const isSuperAdmin =
    user.active && (roles.some((r) => r.isSuperAdmin) || user.email.toLowerCase() === 'anasnp992@gmail.com');

  const rolePermSet = new Set<PermissionKey>();
  for (const r of roles) {
    for (const rp of rolePermissionsTable) {
      if (rp.roleId === r.id) rolePermSet.add(rp.permissionKey);
    }
  }

  const overrides = userPermissionsTable.filter((up) => up.userId === user.id);
  const effectiveSet = new Set<PermissionKey>(isSuperAdmin ? ALL_PERMISSION_KEYS : rolePermSet);

  if (user.active && !isSuperAdmin) {
    for (const ov of overrides) {
      if (ov.effect === 'allow') effectiveSet.add(ov.permissionKey);
      else effectiveSet.delete(ov.permissionKey);
    }
  } else if (!user.active) {
    effectiveSet.clear();
  }

  return {
    user: syncUserPasswordMeta(user),
    roles,
    rolePermissions: Array.from(rolePermSet),
    overrides,
    effectivePermissions: Array.from(effectiveSet),
    branchAssignments: branchAssignmentsTable.filter((b) => b.userId === user.id),
    isSuperAdmin,
  };
}

export function checkPermission(
  session: EffectiveRbacSession | null,
  module: RbacModuleKey,
  action: RbacAction,
): boolean {
  if (!session || !session.user.active) return false;
  if (session.isSuperAdmin) return true;
  return session.effectivePermissions.includes(permKey(module, action));
}

export function canAccessRestaurant(session: EffectiveRbacSession, restaurantId: string): boolean {
  if (session.isSuperAdmin || session.user.restaurantId === 'global') return true;
  if (session.user.restaurantId === restaurantId) return true;
  return session.user.branchIds.includes(restaurantId);
}

export function logAccessAudit(entry: Omit<AccessAuditLog, 'id' | 'createdAtMs'>): AccessAuditLog {
  const rec: AccessAuditLog = {
    ...entry,
    id: `aal-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
    createdAtMs: Date.now(),
  };
  accessAuditLogsTable.unshift(rec);
  if (accessAuditLogsTable.length > 300) accessAuditLogsTable.length = 300;
  persistRbac();
  return rec;
}

export function getSnapshot(actor: EffectiveRbacSession): RbacSnapshot {
  const isGlobal = actor.isSuperAdmin;
  const scopedUsers = isGlobal
    ? usersTable
    : usersTable.filter((u) => u.restaurantId === actor.user.restaurantId || actor.user.branchIds.includes(u.restaurantId));
  const scopedUserIds = new Set(scopedUsers.map((u) => u.id));
  const scopedRoles = isGlobal
    ? rolesTable
    : rolesTable.filter((r) => r.restaurantId === 'global' || r.restaurantId === actor.user.restaurantId);
  const scopedRoleIds = new Set(scopedRoles.map((r) => r.id));

  return {
    users: scopedUsers.map(syncUserPasswordMeta),
    roles: scopedRoles,
    permissions: permissionsTable,
    role_permissions: rolePermissionsTable.filter((rp) => scopedRoleIds.has(rp.roleId)),
    user_permissions: userPermissionsTable.filter((up) => scopedUserIds.has(up.userId)),
    user_roles: userRolesTable.filter((ur) => scopedUserIds.has(ur.userId)),
    branch_assignments: branchAssignmentsTable.filter((ba) => scopedUserIds.has(ba.userId)),
    access_audit_logs: isGlobal
      ? accessAuditLogsTable
      : accessAuditLogsTable.filter(
          (l) => l.restaurantId === actor.user.restaurantId || l.restaurantId === 'global',
        ),
  };
}

export function getSystemRbacSnapshot(): RbacSnapshot {
  return {
    users: [],
    roles: rolesTable,
    permissions: permissionsTable,
    role_permissions: rolePermissionsTable,
    user_permissions: [],
    user_roles: userRolesTable,
    branch_assignments: branchAssignmentsTable,
    access_audit_logs: [],
  };
}

export function getPublicSwitchableUsers(): {
  id: string;
  username: string;
  name: string;
  email: string;
  roleName: string;
  active: boolean;
  hasPassword: boolean;
  restaurantId: string;
}[] {
  return usersTable.map((raw) => {
    const u = syncUserPasswordMeta(raw);
    const r = rolesTable.find((role) => role.id === u.primaryRoleId);
    return {
      id: u.id,
      username: u.username,
      name: u.name,
      email: u.email,
      roleName: r?.name || 'Custom User',
      active: u.active,
      hasPassword: u.hasPassword,
      restaurantId: u.restaurantId,
    };
  });
}

// ---------- Mutations ----------
export function createRbacUser(
  actor: EffectiveRbacSession,
  input: {
    username: string;
    password: string;
    mustChangePassword?: boolean;
    name: string;
    email: string;
    phone?: string;
    restaurantId: string;
    branchIds: string[];
    primaryRoleId: string;
  },
): { user?: RbacUser; error?: string; status?: number } {
  if (!actor.isSuperAdmin && !canAccessRestaurant(actor, input.restaurantId)) {
    return { error: 'Cannot create user outside your authorized restaurant.', status: 403 };
  }
  const role = rolesTable.find((r) => r.id === input.primaryRoleId);
  if (!role) return { error: 'Role not found.', status: 400 };
  if (role.isSuperAdmin && !actor.isSuperAdmin) {
    return { error: 'Only Admin can assign the Admin role.', status: 403 };
  }
  const normUsername = normalizeUsername(input.username);
  if (!isValidUsername(normUsername)) {
    return {
      error: 'Username must be 3–32 characters using letters, numbers, dots, underscores, or hyphens.',
      status: 400,
    };
  }
  if (isUsernameTaken(normUsername)) {
    return { error: 'A user with this username already exists.', status: 409 };
  }
  if (input.password.length < MIN_PASSWORD_LEN || input.password.length > MAX_PASSWORD_LEN) {
    return { error: `Password must be between ${MIN_PASSWORD_LEN} and ${MAX_PASSWORD_LEN} characters.`, status: 400 };
  }
  if (usersTable.some((u) => u.email.toLowerCase() === input.email.trim().toLowerCase())) {
    return { error: 'A user with this email already exists.', status: 409 };
  }

  const ts = new Date().toISOString();
  const user: RbacUser = {
    id: `usr-${Date.now()}-${Math.floor(Math.random() * 999)}`,
    username: normUsername,
    name: input.name.trim(),
    email: input.email.trim().toLowerCase(),
    phone: input.phone?.trim() || undefined,
    active: true,
    hasPassword: true,
    mustChangePassword: Boolean(input.mustChangePassword),
    passwordUpdatedAt: ts,
    restaurantId: input.restaurantId,
    branchIds: input.branchIds.length ? input.branchIds : [input.restaurantId],
    primaryRoleId: role.id,
    createdAt: ts,
    updatedAt: ts,
  };
  usersTable.unshift(user);
  userCredentials.set(user.id, {
    passwordHash: hashPassword(input.password),
    credentialVersion: 1,
    mustChangePassword: Boolean(input.mustChangePassword),
    updatedAt: ts,
  });
  userRolesTable.push({
    userId: user.id,
    roleId: role.id,
    assignedAt: ts,
    assignedBy: actor.user.id,
  });
  logAccessAudit({
    actorUserId: actor.user.id,
    actorEmail: actor.user.email,
    actorRole: actor.roles[0]?.name || 'Admin',
    restaurantId: user.restaurantId,
    action: 'user.created',
    targetType: 'user',
    targetId: user.id,
    summary: `Created user ${user.name} (@${user.username}) with role ${role.name}.`,
  });
  return { user: syncUserPasswordMeta(user) };
}

export function updateRbacUser(
  actor: EffectiveRbacSession,
  userId: string,
  patch: {
    username?: string;
    name?: string;
    phone?: string;
    active?: boolean;
    restaurantId?: string;
    branchIds?: string[];
    primaryRoleId?: string;
  },
): { user?: RbacUser; error?: string; status?: number } {
  const user = getUserById(userId);
  if (!user) return { error: 'User not found.', status: 404 };
  if (!actor.isSuperAdmin && !canAccessRestaurant(actor, user.restaurantId)) {
    return { error: 'Forbidden: user belongs to another restaurant.', status: 403 };
  }
  if (user.id === 'usr-super-admin' && !actor.isSuperAdmin) {
    return { error: 'Cannot modify Admin account.', status: 403 };
  }
  if (patch.username !== undefined) {
    const normUsername = normalizeUsername(patch.username);
    if (!isValidUsername(normUsername)) {
      return {
        error: 'Username must be 3–32 characters using letters, numbers, dots, underscores, or hyphens.',
        status: 400,
      };
    }
    if (isUsernameTaken(normUsername, user.id)) {
      return { error: 'That username is already assigned to another user.', status: 409 };
    }
    user.username = normUsername;
  }
  if (patch.primaryRoleId) {
    const role = rolesTable.find((r) => r.id === patch.primaryRoleId);
    if (!role) return { error: 'Role not found.', status: 400 };
    if (role.isSuperAdmin && !actor.isSuperAdmin) {
      return { error: 'Only Admin can assign Admin role.', status: 403 };
    }
    user.primaryRoleId = role.id;
    const filtered = userRolesTable.filter((ur) => ur.userId !== user.id);
    userRolesTable.length = 0;
    userRolesTable.push(...filtered, {
      userId: user.id,
      roleId: role.id,
      assignedAt: new Date().toISOString(),
      assignedBy: actor.user.id,
    });
  }
  if (patch.name !== undefined) user.name = patch.name.trim();
  if (patch.phone !== undefined) user.phone = patch.phone.trim() || undefined;
  if (patch.active !== undefined && user.id !== 'usr-super-admin') {
    user.active = patch.active;
    if (!patch.active) {
      const cred = userCredentials.get(user.id);
      if (cred) {
        cred.credentialVersion += 1;
        userCredentials.set(user.id, cred);
      }
    }
  }
  if (patch.restaurantId && actor.isSuperAdmin) user.restaurantId = patch.restaurantId;
  if (patch.branchIds) user.branchIds = patch.branchIds;
  user.updatedAt = new Date().toISOString();

  logAccessAudit({
    actorUserId: actor.user.id,
    actorEmail: actor.user.email,
    actorRole: actor.roles[0]?.name || 'Admin',
    restaurantId: user.restaurantId,
    action: patch.active !== undefined ? (patch.active ? 'user.activated' : 'user.deactivated') : patch.username !== undefined ? 'user.username_updated' : 'user.updated',
    targetType: 'user',
    targetId: user.id,
    summary: `Updated user ${user.name} (@${user.username}) (${Object.keys(patch).join(', ')}).`,
  });
  return { user: syncUserPasswordMeta(user) };
}

export function setUserPermissionOverrides(
  actor: EffectiveRbacSession,
  userId: string,
  overrides: { permissionKey: PermissionKey; effect: 'allow' | 'deny' | 'inherit' }[],
): { user?: RbacUser; error?: string; status?: number } {
  const user = getUserById(userId);
  if (!user) return { error: 'User not found.', status: 404 };
  if (!actor.isSuperAdmin && !canAccessRestaurant(actor, user.restaurantId)) {
    return { error: 'Forbidden: user belongs to another restaurant.', status: 403 };
  }
  if (user.id === 'usr-super-admin' && !actor.isSuperAdmin) {
    return { error: 'Cannot alter Admin permissions.', status: 403 };
  }

  // Prevent privilege escalation: non-super-admins can only grant permissions they themselves possess
  if (!actor.isSuperAdmin) {
    for (const ov of overrides) {
      if (ov.effect === 'allow' && !actor.effectivePermissions.includes(ov.permissionKey)) {
        return {
          error: `Cannot grant permission "${ov.permissionKey}" that you do not possess.`,
          status: 403,
        };
      }
    }
  }

  const ts = new Date().toISOString();
  const validKeys = new Set<string>(ALL_PERMISSION_KEYS);
  for (const ov of overrides) {
    if (!validKeys.has(ov.permissionKey)) continue;
    const idx = userPermissionsTable.findIndex(
      (x) => x.userId === userId && x.permissionKey === ov.permissionKey,
    );
    if (ov.effect === 'inherit') {
      if (idx >= 0) userPermissionsTable.splice(idx, 1);
    } else if (idx >= 0) {
      userPermissionsTable[idx] = {
        ...userPermissionsTable[idx],
        effect: ov.effect,
        updatedAt: ts,
        updatedBy: actor.user.id,
      };
    } else {
      userPermissionsTable.push({
        userId,
        permissionKey: ov.permissionKey,
        effect: ov.effect,
        updatedAt: ts,
        updatedBy: actor.user.id,
      });
    }
  }

  logAccessAudit({
    actorUserId: actor.user.id,
    actorEmail: actor.user.email,
    actorRole: actor.roles[0]?.name || 'Admin',
    restaurantId: user.restaurantId,
    action: 'user_permissions.updated',
    targetType: 'permission',
    targetId: userId,
    summary: `Updated ${overrides.length} individual permission override(s) for ${user.name}.`,
  });
  return { user };
}

export function createCustomRole(
  actor: EffectiveRbacSession,
  input: { name: string; description: string; restaurantId: string; permissions: PermissionKey[] },
): { role?: RbacRole; error?: string; status?: number } {
  const slug = input.name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
  if (!slug) return { error: 'Valid role name required.', status: 400 };
  if (rolesTable.some((r) => r.slug === slug)) {
    return { error: 'A role with this name already exists.', status: 409 };
  }
  const role: RbacRole = {
    id: `role-${slug}-${Date.now()}`,
    name: input.name.trim(),
    slug,
    description: input.description.trim() || 'Custom role created in Permission Management Center.',
    isSystem: false,
    isSuperAdmin: false,
    restaurantId: actor.isSuperAdmin ? input.restaurantId : actor.user.restaurantId,
    createdAt: new Date().toISOString(),
  };
  rolesTable.push(role);
  const validKeys = new Set<string>(ALL_PERMISSION_KEYS);
  for (const k of input.permissions) {
    if (!validKeys.has(k)) continue;
    if (!actor.isSuperAdmin && !actor.effectivePermissions.includes(k)) continue;
    rolePermissionsTable.push({ roleId: role.id, permissionKey: k });
  }
  logAccessAudit({
    actorUserId: actor.user.id,
    actorEmail: actor.user.email,
    actorRole: actor.roles[0]?.name || 'Admin',
    restaurantId: role.restaurantId,
    action: 'role.created',
    targetType: 'role',
    targetId: role.id,
    summary: `Created custom role "${role.name}" with ${input.permissions.length} permission(s).`,
  });
  return { role };
}

export function updateRolePermissions(
  actor: EffectiveRbacSession,
  roleId: string,
  permissions: PermissionKey[],
): { role?: RbacRole; error?: string; status?: number } {
  const role = rolesTable.find((r) => r.id === roleId);
  if (!role) return { error: 'Role not found.', status: 404 };
  if (role.isSuperAdmin) return { error: 'Admin role always retains full system access.', status: 403 };
  if (!actor.isSuperAdmin && role.isSystem) {
    return { error: 'Only Admin can modify default system role templates.', status: 403 };
  }

  const validKeys = new Set<string>(ALL_PERMISSION_KEYS);
  const sanitized = permissions.filter(
    (k) => validKeys.has(k) && (actor.isSuperAdmin || actor.effectivePermissions.includes(k)),
  );
  const others = rolePermissionsTable.filter((rp) => rp.roleId !== roleId);
  rolePermissionsTable.length = 0;
  rolePermissionsTable.push(
    ...others,
    ...Array.from(new Set(sanitized)).map((k) => ({ roleId, permissionKey: k })),
  );

  logAccessAudit({
    actorUserId: actor.user.id,
    actorEmail: actor.user.email,
    actorRole: actor.roles[0]?.name || 'Admin',
    restaurantId: role.restaurantId,
    action: 'role_permissions.updated',
    targetType: 'role',
    targetId: role.id,
    summary: `Updated permissions for role "${role.name}" (${sanitized.length} enabled).`,
  });
  return { role };
}

export function deleteCustomRole(
  actor: EffectiveRbacSession,
  roleId: string,
): { ok?: boolean; error?: string; status?: number } {
  const idx = rolesTable.findIndex((r) => r.id === roleId);
  if (idx < 0) return { error: 'Role not found.', status: 404 };
  if (rolesTable[idx].isSystem) return { error: 'Default system roles cannot be deleted.', status: 403 };
  const role = rolesTable[idx];
  rolesTable.splice(idx, 1);
  const remaining = rolePermissionsTable.filter((rp) => rp.roleId !== roleId);
  rolePermissionsTable.length = 0;
  rolePermissionsTable.push(...remaining);
  logAccessAudit({
    actorUserId: actor.user.id,
    actorEmail: actor.user.email,
    actorRole: actor.roles[0]?.name || 'Admin',
    restaurantId: role.restaurantId,
    action: 'role.deleted',
    targetType: 'role',
    targetId: roleId,
    summary: `Deleted custom role "${role.name}".`,
  });
  return { ok: true };
}

export function upsertBranchAssignment(
  actor: EffectiveRbacSession,
  input: { userId: string; restaurantId: string; branchId: string; assignedTables: string[] },
): { assignment?: BranchAssignment; error?: string; status?: number } {
  const user = getUserById(input.userId);
  if (!user) return { error: 'User not found.', status: 404 };
  if (!actor.isSuperAdmin && !canAccessRestaurant(actor, input.restaurantId)) {
    return { error: 'Forbidden: restaurant out of scope.', status: 403 };
  }
  const existingIdx = branchAssignmentsTable.findIndex(
    (b) => b.userId === input.userId && b.restaurantId === input.restaurantId,
  );
  const assignment: BranchAssignment = {
    id: existingIdx >= 0 ? branchAssignmentsTable[existingIdx].id : `ba-${Date.now()}`,
    userId: input.userId,
    restaurantId: input.restaurantId,
    branchId: input.branchId,
    assignedTables: input.assignedTables,
    createdAt: new Date().toISOString(),
  };
  if (existingIdx >= 0) branchAssignmentsTable[existingIdx] = assignment;
  else branchAssignmentsTable.push(assignment);

  if (!user.branchIds.includes(input.restaurantId)) {
    user.branchIds = [...user.branchIds, input.restaurantId];
  }

  logAccessAudit({
    actorUserId: actor.user.id,
    actorEmail: actor.user.email,
    actorRole: actor.roles[0]?.name || 'Admin',
    restaurantId: input.restaurantId,
    action: 'branch_assignment.saved',
    targetType: 'branch',
    targetId: assignment.id,
    summary: `Assigned ${user.name} to branch ${input.branchId} (tables: ${input.assignedTables.length ? input.assignedTables.join(', ') : 'All'}).`,
  });
  return { assignment };
}

export function hydrateRbacFromCloud(
  actor: EffectiveRbacSession,
  payload: {
    roles?: RbacRole[];
    rolePermissions?: { roleId: string; permissions: PermissionKey[] }[];
    userRoles?: { userId: string; primaryRoleId: string; branchIds?: string[] }[];
  },
): { appliedRoles: number; appliedMatrices: number; appliedAssignments: number } {
  if (!actor.isSuperAdmin) {
    return { appliedRoles: 0, appliedMatrices: 0, appliedAssignments: 0 };
  }
  const validKeys = new Set<string>(ALL_PERMISSION_KEYS);
  let appliedRoles = 0;
  let appliedMatrices = 0;
  let appliedAssignments = 0;

  if (Array.isArray(payload.roles)) {
    for (const r of payload.roles.slice(0, 60)) {
      if (!r?.id || !r?.name) continue;
      if (!rolesTable.some((existing) => existing.id === r.id)) {
        rolesTable.push({
          id: r.id,
          name: r.name.slice(0, 60),
          slug: (r.slug || r.id).slice(0, 60),
          description: (r.description || '').slice(0, 240),
          isSystem: Boolean(r.isSystem),
          isSuperAdmin: false, // Never escalate via cloud sync
          restaurantId: r.restaurantId || 'global',
          createdAt: r.createdAt || new Date().toISOString(),
        });
        appliedRoles += 1;
      }
    }
  }

  if (Array.isArray(payload.rolePermissions)) {
    for (const entry of payload.rolePermissions.slice(0, 60)) {
      const target = rolesTable.find((r) => r.id === entry.roleId);
      if (!target || target.isSuperAdmin) continue;
      const sanitized = Array.from(
        new Set((entry.permissions || []).filter((k) => validKeys.has(k))),
      );
      const others = rolePermissionsTable.filter((rp) => rp.roleId !== entry.roleId);
      rolePermissionsTable.length = 0;
      rolePermissionsTable.push(
        ...others,
        ...sanitized.map((k) => ({ roleId: entry.roleId, permissionKey: k })),
      );
      appliedMatrices += 1;
    }
  }

  if (Array.isArray(payload.userRoles)) {
    for (const ur of payload.userRoles.slice(0, 120)) {
      const user = getUserById(ur.userId);
      if (!user || user.id === 'usr-super-admin') continue;
      const targetRole = rolesTable.find((r) => r.id === ur.primaryRoleId);
      if (targetRole && !targetRole.isSuperAdmin) {
        user.primaryRoleId = targetRole.id;
        const others = userRolesTable.filter((x) => x.userId !== user.id);
        userRolesTable.length = 0;
        userRolesTable.push(...others, {
          userId: user.id,
          roleId: targetRole.id,
          assignedAt: new Date().toISOString(),
          assignedBy: actor.user.id,
        });
      }
      if (Array.isArray(ur.branchIds)) {
        user.branchIds = ur.branchIds.filter((x) => typeof x === 'string' && x.length > 0).slice(0, 30);
      }
      appliedAssignments += 1;
    }
  }

  if (appliedRoles || appliedMatrices || appliedAssignments) {
    logAccessAudit({
      actorUserId: actor.user.id,
      actorEmail: actor.user.email,
      actorRole: actor.roles[0]?.name || 'Admin',
      restaurantId: 'global',
      action: 'rbac.cloud_hydrated',
      targetType: 'role',
      targetId: 'firestore',
      summary: `Synced ${appliedRoles} role(s), ${appliedMatrices} matrix(es), and ${appliedAssignments} staff assignment(s) from Cloud Firestore.`,
    });
  } else {
    persistRbac();
  }
  return { appliedRoles, appliedMatrices, appliedAssignments };
}

