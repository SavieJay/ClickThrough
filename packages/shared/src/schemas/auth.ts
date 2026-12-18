import { z } from 'zod';
import { ROLES, API_SCOPES } from '../rbac';

export const emailSchema = z.string().trim().toLowerCase().email().max(254);
export const passwordSchema = z
  .string()
  .min(10, 'Password must be at least 10 characters')
  .max(200);

export const signupSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  name: z.string().trim().min(1).max(120),
  workspaceName: z.string().trim().min(1).max(120).optional(),
});
export type SignupInput = z.infer<typeof signupSchema>;

export const loginSchema = z.object({ email: emailSchema, password: z.string().min(1).max(200) });
export type LoginInput = z.infer<typeof loginSchema>;

export const createWorkspaceSchema = z.object({ name: z.string().trim().min(1).max(120) });
export const updateWorkspaceSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  logoUrl: z.string().url().max(2048).nullable().optional(),
  retentionDays: z.number().int().min(1).max(3650).nullable().optional(),
});

export const roleSchema = z.enum(ROLES);
export const inviteSchema = z.object({ email: emailSchema, role: roleSchema.default('editor') });
export const acceptInviteSchema = z.object({
  token: z.string().min(20).max(200),
  // Required only when the invitee has no account yet
  name: z.string().trim().min(1).max(120).optional(),
  password: passwordSchema.optional(),
});
export const updateMemberSchema = z.object({ role: roleSchema });

export const createApiKeySchema = z.object({
  name: z.string().trim().min(1).max(120),
  scopes: z.array(z.enum(API_SCOPES)).min(1),
  expiresAt: z.coerce.date().optional(),
});
