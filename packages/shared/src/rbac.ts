export const ROLES = ['owner', 'admin', 'editor', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

/** Permissions are `resource:action`. Roles are cumulative from viewer → owner. */
export const PERMISSIONS = [
  'workspace:read',
  'workspace:update',
  'workspace:delete',
  'billing:manage',
  'member:read',
  'member:invite',
  'member:update',
  'member:remove',
  'apikey:manage',
  'video:read',
  'video:write',
  'video:delete',
  'video:publish',
  'report:read',
  'report:export',
  'viewer:privacy',
  'webhook:manage',
  'integration:manage',
  'audit:read',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const VIEWER: Permission[] = ['workspace:read', 'member:read', 'video:read', 'report:read'];
const EDITOR: Permission[] = [
  ...VIEWER,
  'video:write',
  'video:delete',
  'video:publish',
  'report:export',
];
const ADMIN: Permission[] = [
  ...EDITOR,
  'workspace:update',
  'member:invite',
  'member:update',
  'member:remove',
  'apikey:manage',
  'viewer:privacy',
  'webhook:manage',
  'integration:manage',
  'audit:read',
];
const OWNER: Permission[] = [...ADMIN, 'workspace:delete', 'billing:manage'];

export const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  viewer: new Set(VIEWER),
  editor: new Set(EDITOR),
  admin: new Set(ADMIN),
  owner: new Set(OWNER),
};

export function can(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}

export const ROLE_RANK: Record<Role, number> = { viewer: 0, editor: 1, admin: 2, owner: 3 };

/** A member may only grant roles at or below their own rank (owners may grant owner). */
export function canAssignRole(actor: Role, target: Role): boolean {
  return ROLE_RANK[actor] >= ROLE_RANK[target] && can(actor, 'member:update');
}

/** API key scopes map to permissions directly. */
export const API_SCOPES = [
  'videos:read',
  'videos:write',
  'viewers:read',
  'viewers:write',
  'reports:read',
  'exports:write',
  'webhooks:write',
] as const;
export type ApiScope = (typeof API_SCOPES)[number];

export const SCOPE_PERMISSIONS: Record<ApiScope, Permission[]> = {
  'videos:read': ['video:read', 'workspace:read'],
  'videos:write': ['video:read', 'video:write', 'video:delete', 'video:publish'],
  'viewers:read': ['report:read'],
  'viewers:write': ['viewer:privacy'],
  'reports:read': ['report:read'],
  'exports:write': ['report:export'],
  'webhooks:write': ['webhook:manage'],
};

export function scopesGrant(scopes: readonly string[], permission: Permission): boolean {
  return scopes.some((s) => SCOPE_PERMISSIONS[s as ApiScope]?.includes(permission));
}
