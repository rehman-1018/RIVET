import { z } from 'zod';
import { DEPARTMENTS } from './filters';
import type { Rpc, Result } from './ops';

export const REQUESTABLE_ROLES = ['admin', 'manager', 'analyst', 'store_ops'] as const;
export const ALL_ROLES = ['admin', 'manager', 'analyst', 'store_ops', 'viewer'] as const;
export const ACCOUNT_STATUSES = ['pending', 'approved', 'rejected', 'suspended'] as const;

export const ROLE_LABEL: Record<(typeof ALL_ROLES)[number], string> = {
  admin: 'Company Admin',
  manager: 'Store Manager',
  analyst: 'Analyst',
  store_ops: 'Worker',
  viewer: 'Viewer (Read-only)',
};

const optText = (max: number) =>
  z.preprocess((v) => (v === '' || v == null ? null : String(v).trim()), z.string().max(max).nullable());
const optUuid = z.preprocess((v) => (v === '' || v == null ? null : v), z.guid().nullable());

export const UserSchemas = {
  register: z
    .object({
      fullName: z.string().trim().min(2, 'Enter your full name (at least 2 characters).').max(120),
      email: z.string().trim().email('Enter a valid email address.').max(200).transform((s) => s.toLowerCase()),
      phone: z.preprocess(
        (v) => (v === '' || v == null ? null : String(v).trim()),
        z.string().regex(/^\+?[0-9]{8,15}$/, 'Enter a valid phone number (8-15 digits).').nullable().optional(),
      ),
      password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
      confirmPassword: z.string().min(8, 'Confirm your password.').max(128),
      invitationToken: optText(160).optional(),
      companyMode: z.enum(['create_company', 'join_existing', 'legacy']).optional(),
      companyName: optText(120).optional(),
      companyCode: optText(24).optional(),
      companyId: optUuid.optional(),
      requestedRole: z.enum(REQUESTABLE_ROLES).optional(),
      designation: optText(80).optional(),
      city: z.preprocess((v) => (v == null ? '' : String(v).trim()), z.string().max(80)),
      requestedRegion: optText(80).optional(),
      requestedStoreId: optUuid.optional(),
      reason: optText(500).optional(),
    })
    .superRefine((d, ctx) => {
      if (d.password !== d.confirmPassword) {
        ctx.addIssue({ code: 'custom', message: 'Passwords do not match.', path: ['confirmPassword'] });
      }
      if (d.invitationToken) {
        return; // Invitation controls role, company, and store strictly server-side
      }
      if (!d.requestedRole) {
        ctx.addIssue({ code: 'custom', message: 'Select a role to register.', path: ['requestedRole'] });
        return;
      }
      if (d.city.length < 2) {
        ctx.addIssue({ code: 'custom', message: 'Enter your city.', path: ['city'] });
      }
      if (d.requestedRole === 'admin') {
        if (d.companyMode === 'create_company') {
          if (!d.companyName || d.companyName.length < 2) {
            ctx.addIssue({ code: 'custom', message: 'Enter your company name (at least 2 characters).', path: ['companyName'] });
          }
          if (d.companyCode && !/^[A-Za-z0-9_-]{3,24}$/.test(d.companyCode.replace(/\s+/g, '-'))) {
            ctx.addIssue({
              code: 'custom',
              message: 'Company identifier must be 3-24 letters, digits, hyphens, or underscores.',
              path: ['companyCode'],
            });
          }
        }
      }
      if ((d.requestedRole === 'manager' || d.requestedRole === 'store_ops') && d.companyMode !== 'legacy') {
        if (d.companyId && !d.requestedStoreId) {
          ctx.addIssue({
            code: 'custom',
            message:
              d.requestedRole === 'manager'
                ? 'Store selection is mandatory for Store Manager accounts.'
                : 'Store selection is mandatory for Worker accounts.',
            path: ['requestedStoreId'],
          });
        }
        if (d.companyMode === 'join_existing' && !d.companyId) {
          ctx.addIssue({ code: 'custom', message: 'Select your company first.', path: ['companyId'] });
        }
        if (d.companyMode === 'join_existing' && (!d.designation || d.designation.length < 2)) {
          ctx.addIssue({
            code: 'custom',
            message:
              d.requestedRole === 'manager' ? 'Enter your manager designation.' : 'Enter your worker designation.',
            path: ['designation'],
          });
        }
      }
    }),

  decision: z.object({
    requestId: z.guid(),
    decision: z.enum(['approved', 'rejected']),
    approvedRole: z.preprocess((v) => (v === '' || v == null ? null : v), z.enum(ALL_ROLES).nullable()),
    region: optText(80),
    storeId: optUuid,
    reason: optText(500),
  }),

  manageUser: z.object({
    userId: z.guid(),
    role: z.preprocess((v) => (v === '' || v == null ? null : v), z.enum(ALL_ROLES).nullable()),
    accountStatus: z.preprocess((v) => (v === '' || v == null ? null : v), z.enum(ACCOUNT_STATUSES).nullable()),
    scopeRegion: optText(80),
    storeId: optUuid,
    department: z.preprocess((v) => (v === '' || v == null ? null : v), z.enum(DEPARTMENTS).nullable()),
    isActive: z.preprocess((v) => (v === '' || v == null ? null : v === 'true' || v === true), z.boolean().nullable()),
    reason: optText(500),
    clearScope: z.preprocess((v) => v === 'true' || v === true || v === '1', z.boolean()).default(false),
    designation: optText(80).optional(),
  }),

  managerManageWorker: z.object({
    userId: z.guid(),
    accountStatus: z.enum(['approved', 'suspended']),
    reason: optText(500),
  }),

  policy: z.object({
    roleName: z.enum(ALL_ROLES),
    allowManagerApproval: z.preprocess((v) => v === 'true' || v === true || v === '1', z.boolean()),
  }),
};

/** Postgres / PostgREST codes meaning "the schema object this code calls is not in the database". */
const SCHEMA_MISSING_CODES = new Set(['PGRST202', 'PGRST205', '42883', '42P01', '42703', 'PGRST204']);
export const REGISTRATION_MIGRATION = '20261217000005_company_store_role_isolation.sql';

/** True when the error shows that a required migration has not been applied to the connected Supabase project. */
export function isSchemaMissingError(e: { message?: string; code?: string } | null | undefined): boolean {
  if (!e) return false;
  if (e.code && SCHEMA_MISSING_CODES.has(e.code)) return true;
  return /could not find the (function|table)|schema cache|relation .* does not exist|function .* does not exist/i.test(
    e.message ?? '',
  );
}

export const SCHEMA_NOT_MIGRATED_MESSAGE =
  `Account registration is not available yet because the database migration ${REGISTRATION_MIGRATION} has not been applied to this Supabase project. ` +
  'An administrator must apply it (supabase db push, or paste the file into the Supabase SQL Editor) and then retry. No account was created.';

export function mapAdminDbError(e: { message: string; code?: string }): {
  kind: 'permission' | 'notfound' | 'validation' | 'database' | 'schema';
  error: string;
} {
  const m = e.message ?? '';
  if (isSchemaMissingError(e)) {
    return { kind: 'schema', error: SCHEMA_NOT_MIGRATED_MESSAGE };
  }
  if (/already_decided/.test(m)) {
    return { kind: 'validation', error: 'This registration request has already been handled by another approver.' };
  }
  if (/self_approval_forbidden/.test(m)) {
    return { kind: 'permission', error: 'You cannot approve or reject your own account request.' };
  }
  if (/role_escalation_forbidden/.test(m)) {
    return { kind: 'permission', error: 'Store Managers cannot grant Company Admin or Store Manager roles.' };
  }
  if (/manager_cannot_approve_admin/.test(m)) {
    return { kind: 'validation', error: 'Store Managers can never be permitted to approve Company Admin accounts.' };
  }
  if (/store_required_for_store_ops|store_required_for_role/.test(m)) {
    return { kind: 'validation', error: 'Assign a store when approving or registering a Store Manager or Worker account.' };
  }
  if (/store_required_for_manager/.test(m)) {
    return { kind: 'validation', error: 'Store Managers must be assigned to a specific store within the company.' };
  }
  if (/cross_company_store_mismatch/.test(m)) {
    return { kind: 'validation', error: 'The selected store does not belong to the authorized company.' };
  }
  if (/company_already_exists/.test(m)) {
    return {
      kind: 'validation',
      error: 'A company with that identifier already exists. Ask that Company Admin for an invitation link instead.',
    };
  }
  if (/invalid_company_code/.test(m)) {
    return { kind: 'validation', error: 'Company identifier must be 3-24 alphanumeric characters, dashes, or underscores.' };
  }
  if (/invitation_not_found/.test(m)) {
    return { kind: 'notfound', error: 'This invitation link is invalid or could not be found.' };
  }
  if (/invitation_revoked/.test(m)) {
    return { kind: 'validation', error: 'This invitation has been revoked and can no longer be used.' };
  }
  if (/invitation_already_used/.test(m)) {
    return { kind: 'validation', error: 'This invitation has already been accepted.' };
  }
  if (/invitation_expired/.test(m)) {
    return { kind: 'validation', error: 'This invitation has expired. Ask your admin or manager for a fresh invite.' };
  }
  if (/invitation_identity_mismatch/.test(m)) {
    return { kind: 'permission', error: 'Your email or phone number does not match the invited recipient.' };
  }
  if (/last_admin_protected/.test(m)) {
    return { kind: 'validation', error: 'Cannot demote or suspend the last active Company Admin account.' };
  }
  if (/already_assigned/.test(m)) {
    return { kind: 'validation', error: 'This item already has an owner assigned.' };
  }
  if (/invalid_assignee/.test(m)) {
    return { kind: 'validation', error: 'Selected user is not active, approved, or authorized for this store.' };
  }
  if (e.code === '42501' || /not_permitted_or_not_found|row-level security|permission denied/i.test(m)) {
    return { kind: 'permission', error: 'Not permitted, or the record is outside your authorized company or store scope.' };
  }
  if (e.code === '23505' || /duplicate key|already exists/i.test(m)) {
    return { kind: 'validation', error: 'A registration request or unique identifier already exists.' };
  }
  if (/invalid_input/.test(m) || e.code === '22023' || e.code === '22P02') {
    return { kind: 'validation', error: 'Submitted values were rejected as invalid.' };
  }
  return { kind: 'database', error: 'Database operation failed. Please retry.' };
}

async function runRpc<T extends z.ZodTypeAny>(
  rpc: Rpc,
  schema: T,
  input: unknown,
  fn: string,
  args: (d: z.infer<T>) => Record<string, unknown>,
): Promise<Result> {
  const p = schema.safeParse(input);
  if (!p.success) {
    return {
      ok: false,
      kind: 'validation',
      error: p.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; '),
    };
  }
  const { data, error } = await rpc.rpc(fn, args(p.data));
  return error ? { ok: false, ...mapAdminDbError(error) } : { ok: true, data };
}

export const decideRegistration = (rpc: Rpc, input: unknown) =>
  runRpc(rpc, UserSchemas.decision, input, 'decide_registration_request', (d) => ({
    p_request_id: d.requestId,
    p_decision: d.decision,
    p_approved_role: d.approvedRole,
    p_region: d.region,
    p_store_id: d.storeId,
    p_reason: d.reason,
  }));

export const adminManageUser = (rpc: Rpc, input: unknown) =>
  runRpc(rpc, UserSchemas.manageUser, input, 'admin_manage_user', (d) => ({
    p_target_user: d.userId,
    p_role: d.role,
    p_account_status: d.accountStatus,
    p_scope_region: d.scopeRegion,
    p_store_id: d.storeId,
    p_department: d.department,
    p_is_active: d.isActive,
    p_reason: d.reason,
    p_clear_scope: d.clearScope,
    p_designation: d.designation ?? null,
  }));

export const managerManageWorker = (rpc: Rpc, input: unknown) =>
  runRpc(rpc, UserSchemas.managerManageWorker, input, 'manager_manage_worker', (d) => ({
    p_target_user: d.userId,
    p_account_status: d.accountStatus,
    p_reason: d.reason,
  }));

export const updateApprovalPolicy = (rpc: Rpc, input: unknown) =>
  runRpc(rpc, UserSchemas.policy, input, 'update_approval_policy', (d) => ({
    p_role_name: d.roleName,
    p_allow_manager: d.allowManagerApproval,
  }));
