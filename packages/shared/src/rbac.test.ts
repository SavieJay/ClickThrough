import { describe, expect, it } from 'vitest';
import { can, canAssignRole, scopesGrant } from './rbac';

describe('rbac', () => {
  it('grants cumulative permissions', () => {
    expect(can('viewer', 'video:read')).toBe(true);
    expect(can('viewer', 'video:write')).toBe(false);
    expect(can('editor', 'video:write')).toBe(true);
    expect(can('editor', 'member:invite')).toBe(false);
    expect(can('admin', 'member:invite')).toBe(true);
    expect(can('admin', 'billing:manage')).toBe(false);
    expect(can('owner', 'billing:manage')).toBe(true);
  });
  it('prevents escalation when assigning roles', () => {
    expect(canAssignRole('admin', 'owner')).toBe(false);
    expect(canAssignRole('admin', 'editor')).toBe(true);
    expect(canAssignRole('owner', 'owner')).toBe(true);
    expect(canAssignRole('editor', 'viewer')).toBe(false);
  });
  it('maps api scopes to permissions', () => {
    expect(scopesGrant(['videos:read'], 'video:read')).toBe(true);
    expect(scopesGrant(['videos:read'], 'video:write')).toBe(false);
  });
});
