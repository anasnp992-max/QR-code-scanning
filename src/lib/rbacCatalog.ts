export type RbacAction = 'view' | 'create' | 'edit' | 'delete' | 'approve' | 'export';

export type RbacModuleKey =
  | 'dashboard'
  | 'user_management'
  | 'permission_management'
  | 'restaurant_management'
  | 'branch_management'
  | 'table_management'
  | 'qr_code_management'
  | 'food_categories'
  | 'food_products'
  | 'inventory'
  | 'order_management'
  | 'kitchen_display'
  | 'waiter_dashboard'
  | 'customer_management'
  | 'billing'
  | 'payments'
  | 'invoices'
  | 'reports_analytics'
  | 'staff_management'
  | 'settings'
  | 'notifications';

export interface RbacModuleDef {
  key: RbacModuleKey;
  label: string;
  group: 'Core' | 'Operations' | 'Menu & Stock' | 'Finance' | 'Admin';
  actions: RbacAction[];
}

export const RBAC_ACTIONS: { key: RbacAction; label: string; short: string }[] = [
  { key: 'view', label: 'View', short: 'V' },
  { key: 'create', label: 'Create', short: 'C' },
  { key: 'edit', label: 'Edit', short: 'E' },
  { key: 'delete', label: 'Delete', short: 'D' },
  { key: 'approve', label: 'Approve', short: 'A' },
  { key: 'export', label: 'Export', short: 'X' },
];

export const RBAC_MODULES: RbacModuleDef[] = [
  { key: 'dashboard', label: 'Dashboard', group: 'Core', actions: ['view', 'create', 'edit', 'delete', 'approve', 'export'] },
  { key: 'notifications', label: 'Notifications', group: 'Core', actions: ['view', 'create', 'edit', 'delete', 'approve', 'export'] },
  { key: 'order_management', label: 'Order Management', group: 'Operations', actions: ['view', 'create', 'edit', 'delete', 'approve', 'export'] },
  { key: 'kitchen_display', label: 'Kitchen Display System', group: 'Operations', actions: ['view', 'create', 'edit', 'delete', 'approve', 'export'] },
  { key: 'waiter_dashboard', label: 'Waiter Dashboard', group: 'Operations', actions: ['view', 'create', 'edit', 'delete', 'approve', 'export'] },
  { key: 'table_management', label: 'Table Management', group: 'Operations', actions: ['view', 'create', 'edit', 'delete', 'approve', 'export'] },
  { key: 'qr_code_management', label: 'QR Code Management', group: 'Operations', actions: ['view', 'create', 'edit', 'delete', 'approve', 'export'] },
  { key: 'food_categories', label: 'Food Categories', group: 'Menu & Stock', actions: ['view', 'create', 'edit', 'delete', 'approve', 'export'] },
  { key: 'food_products', label: 'Food Products', group: 'Menu & Stock', actions: ['view', 'create', 'edit', 'delete', 'approve', 'export'] },
  { key: 'inventory', label: 'Inventory', group: 'Menu & Stock', actions: ['view', 'create', 'edit', 'delete', 'approve', 'export'] },
  { key: 'customer_management', label: 'Customer Management', group: 'Menu & Stock', actions: ['view', 'create', 'edit', 'delete', 'approve', 'export'] },
  { key: 'billing', label: 'Billing', group: 'Finance', actions: ['view', 'create', 'edit', 'delete', 'approve', 'export'] },
  { key: 'payments', label: 'Payments', group: 'Finance', actions: ['view', 'create', 'edit', 'delete', 'approve', 'export'] },
  { key: 'invoices', label: 'Invoices', group: 'Finance', actions: ['view', 'create', 'edit', 'delete', 'approve', 'export'] },
  { key: 'reports_analytics', label: 'Reports & Analytics', group: 'Finance', actions: ['view', 'create', 'edit', 'delete', 'approve', 'export'] },
  { key: 'user_management', label: 'User Management', group: 'Admin', actions: ['view', 'create', 'edit', 'delete', 'approve', 'export'] },
  { key: 'permission_management', label: 'Permission Management', group: 'Admin', actions: ['view', 'create', 'edit', 'delete', 'approve', 'export'] },
  { key: 'restaurant_management', label: 'Restaurant Management', group: 'Admin', actions: ['view', 'create', 'edit', 'delete', 'approve', 'export'] },
  { key: 'branch_management', label: 'Branch Management', group: 'Admin', actions: ['view', 'create', 'edit', 'delete', 'approve', 'export'] },
  { key: 'staff_management', label: 'Staff Management', group: 'Admin', actions: ['view', 'create', 'edit', 'delete', 'approve', 'export'] },
  { key: 'settings', label: 'Settings', group: 'Admin', actions: ['view', 'create', 'edit', 'delete', 'approve', 'export'] },
];

export type PermissionKey = `${RbacModuleKey}:${RbacAction}`;

export function permKey(module: RbacModuleKey, action: RbacAction): PermissionKey {
  return `${module}:${action}`;
}

export interface RbacUser {
  id: string;
  username: string;
  name: string;
  email: string;
  phone?: string;
  active: boolean;
  hasPassword: boolean;
  mustChangePassword?: boolean;
  passwordUpdatedAt?: string;
  restaurantId: string;
  branchIds: string[];
  primaryRoleId: string;
  createdAt: string;
  updatedAt: string;
}

export interface RbacAuthStatus {
  initialized: boolean;
  hasEnvAdminPassword: boolean;
  superAdminUsername: string;
}

export interface PublicRbacDirectoryUser {
  id: string;
  username: string;
  name: string;
  email: string;
  roleName: string;
  active: boolean;
  hasPassword: boolean;
  restaurantId: string;
}

export interface RbacRole {
  id: string;
  name: string;
  slug: string;
  description: string;
  isSystem: boolean;
  isSuperAdmin: boolean;
  restaurantId: string; // 'global' for system templates
  createdAt: string;
}

export interface RbacPermission {
  id: string;
  key: PermissionKey;
  module: RbacModuleKey;
  action: RbacAction;
  label: string;
}

export interface RolePermission {
  roleId: string;
  permissionKey: PermissionKey;
}

export interface UserPermissionOverride {
  userId: string;
  permissionKey: PermissionKey;
  effect: 'allow' | 'deny';
  updatedAt: string;
  updatedBy: string;
}

export interface UserRoleAssignment {
  userId: string;
  roleId: string;
  assignedAt: string;
  assignedBy: string;
}

export interface BranchAssignment {
  id: string;
  userId: string;
  restaurantId: string;
  branchId: string;
  assignedTables: string[];
  createdAt: string;
}

export interface AccessAuditLog {
  id: string;
  actorUserId: string;
  actorEmail: string;
  actorRole: string;
  restaurantId: string;
  action: string;
  targetType: 'user' | 'role' | 'permission' | 'branch' | 'access_denied';
  targetId: string;
  summary: string;
  createdAtMs: number;
}

export interface EffectiveRbacSession {
  user: RbacUser;
  roles: RbacRole[];
  rolePermissions: PermissionKey[];
  overrides: UserPermissionOverride[];
  effectivePermissions: PermissionKey[];
  branchAssignments: BranchAssignment[];
  isSuperAdmin: boolean;
}

export interface RbacSnapshot {
  users: RbacUser[];
  roles: RbacRole[];
  permissions: RbacPermission[];
  role_permissions: RolePermission[];
  user_permissions: UserPermissionOverride[];
  user_roles: UserRoleAssignment[];
  branch_assignments: BranchAssignment[];
  access_audit_logs: AccessAuditLog[];
}

export const NAV_PERMISSION_MAP: Record<string, { module: RbacModuleKey; action: RbacAction }> = {
  dashboard: { module: 'dashboard', action: 'view' },
  orders: { module: 'order_management', action: 'view' },
  kitchen: { module: 'kitchen_display', action: 'view' },
  waiter: { module: 'waiter_dashboard', action: 'view' },
  tables: { module: 'table_management', action: 'view' },
  menu: { module: 'food_products', action: 'view' },
  settlement: { module: 'payments', action: 'view' },
  inventory: { module: 'inventory', action: 'view' },
  ai_studio: { module: 'reports_analytics', action: 'view' },
  crm: { module: 'customer_management', action: 'view' },
  analytics_ops: { module: 'reports_analytics', action: 'view' },
  permissions: { module: 'permission_management', action: 'view' },
  admin_panel: { module: 'branch_management', action: 'view' },
};

export function hasEffectivePermission(
  session: EffectiveRbacSession | null,
  module: RbacModuleKey,
  action: RbacAction,
): boolean {
  if (!session || !session.user.active) return false;
  if (session.isSuperAdmin) return true;
  return session.effectivePermissions.includes(permKey(module, action));
}
