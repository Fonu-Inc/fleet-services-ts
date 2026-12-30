import { EntitySchema } from '@mikro-orm/core';

export class AuthRoleRecord {
  id!: number;
  name!: string;
}

export const AuthRoleRecordSchema = new EntitySchema<AuthRoleRecord>({
  class: AuthRoleRecord,
  tableName: 'auth_roles',
  properties: {
    id: { type: 'number', primary: true },
    name: { type: 'string', length: 64, unique: true },
  },
});

export class AuthSessionRecord {
  refreshToken!: string;
  userId!: string;
  email!: string;
  roleId!: number;
  tenantId!: string;
  updatedAt!: Date;
  familyId?: string | null;
  spentAt?: Date | null;
  mobile?: boolean;
}

export const AuthSessionRecordSchema = new EntitySchema<AuthSessionRecord>({
  class: AuthSessionRecord,
  tableName: 'auth_sessions',
  properties: {
    refreshToken: { type: 'string', primary: true },
    userId: { type: 'string', length: 64 },
    email: { type: 'string', length: 128 },
    roleId: { type: 'number' },
    tenantId: { type: 'string', length: 64, default: 'default' },
    updatedAt: {
      type: 'datetime',
      onUpdate: () => new Date(),
      defaultRaw: 'now()',
    },
    familyId: { fieldName: 'family_id', type: 'string', length: 64, nullable: true },
    spentAt: { fieldName: 'spent_at', type: 'datetime', nullable: true },
    mobile: { type: 'boolean', default: false },
  },
});

export class TenantTerminationRecord {
  tenantId!: string;
  reason!: string;
  terminatedBy!: string;
  terminatedAt!: Date;
  simsDeactivated!: number;
  usersDisabled!: number;
}

export const TenantTerminationRecordSchema = new EntitySchema<TenantTerminationRecord>({
  class: TenantTerminationRecord,
  tableName: 'tenant_terminations',
  properties: {
    tenantId: { fieldName: 'tenant_id', type: 'string', length: 64, primary: true },
    reason: { type: 'text' },
    terminatedBy: { fieldName: 'terminated_by', type: 'string', length: 64 },
    terminatedAt: { fieldName: 'terminated_at', type: 'datetime', defaultRaw: 'now()' },
    simsDeactivated: { fieldName: 'sims_deactivated', type: 'number', default: 0 },
    usersDisabled: { fieldName: 'users_disabled', type: 'number', default: 0 },
  },
});

export class TenantSuspensionRecord {
  tenantId!: string;
  suspendedAt!: Date;
  suspendedBy!: string;
  reason!: string;
  cause!: string;
  unpaidSince?: string | null;
  graceDays?: number | null;
  cascadeStatus!: string;
  cascadeProgress!: Record<string, unknown>;
  cascadeAttempts!: number;
  cascadeLastError?: string | null;
  cascadeCompletedAt?: Date | null;
  updatedAt!: Date;
}

export const TenantSuspensionRecordSchema = new EntitySchema<TenantSuspensionRecord>({
  class: TenantSuspensionRecord,
  tableName: 'tenant_suspensions',
  properties: {
    tenantId: { fieldName: 'tenant_id', type: 'string', length: 64, primary: true },
    suspendedAt: { fieldName: 'suspended_at', type: 'datetime', defaultRaw: 'now()' },
    suspendedBy: { fieldName: 'suspended_by', type: 'string', length: 64 },
    reason: { type: 'text' },
    cause: { type: 'string', length: 16, default: 'manual' },
    unpaidSince: { fieldName: 'unpaid_since', type: 'date', nullable: true },
    graceDays: { fieldName: 'grace_days', type: 'integer', nullable: true },
    cascadeStatus: { fieldName: 'cascade_status', type: 'string', length: 16, default: 'complete' },
    cascadeProgress: { fieldName: 'cascade_progress', type: 'json', defaultRaw: "'{}'" },
    cascadeAttempts: { fieldName: 'cascade_attempts', type: 'integer', default: 0 },
    cascadeLastError: { fieldName: 'cascade_last_error', type: 'text', nullable: true },
    cascadeCompletedAt: { fieldName: 'cascade_completed_at', type: 'datetime', nullable: true },
    updatedAt: { fieldName: 'updated_at', type: 'datetime', defaultRaw: 'now()' },
  },
});

export class AuthUserRecord {
  id!: string;
  email!: string;
  passwordHash!: string;
  roleId!: number;
  tenantId!: string;
  accountStatus!: string;
  suspensionCause?: string | null;
  customRoleId?: string | null;
  emailVerificationToken?: string | null;
  profile?: {
    fullName: string | null;
    phoneNumber: string | null;
    address: string | null;
    profilePictureUrl: string | null;
  };
  notificationPreferences?: {
    emailAlerts: boolean;
    smsAlerts: boolean;
    pushAlerts: boolean;
    incidentAlerts: boolean;
    jobUpdates: boolean;
    marketingAnnouncements: boolean;
  };
  dispatcherPreferences?: {
    timezone: string;
    shiftStart: string;
    shiftEnd: string;
    workDays: number[];
  };
  createdAt!: Date;
}

export const AuthUserRecordSchema = new EntitySchema<AuthUserRecord>({
  class: AuthUserRecord,
  tableName: 'auth_users',
  properties: {
    id: { type: 'string', primary: true },
    // Unique per email and account scope (auth_users_email_scope_unique), not per email.
    email: { type: 'string', length: 128 },
    passwordHash: { type: 'string' },
    roleId: { type: 'number' },
    tenantId: { type: 'string', length: 64, default: 'default' },
    accountStatus: { type: 'string', length: 20, default: 'enabled' },
    suspensionCause: { fieldName: 'suspension_cause', type: 'string', length: 16, nullable: true },
    customRoleId: { fieldName: 'custom_role_id', type: 'string', length: 64, nullable: true },
    emailVerificationToken: { type: 'string', length: 128, nullable: true },
    profile: { type: 'json', nullable: true },
    notificationPreferences: { type: 'json', nullable: true },
    dispatcherPreferences: { type: 'json', nullable: true },
    createdAt: { type: 'datetime', defaultRaw: 'now()' },
  },
});

export class InviteRecord {
  id!: string;
  email!: string;
  roleId!: number;
  tenantId!: string;
  token!: string;
  invitedBy!: string;
  status!: string;
  expiresAt!: Date;
  createdAt!: Date;
  fullName?: string | null;
}

export const InviteRecordSchema = new EntitySchema<InviteRecord>({
  class: InviteRecord,
  tableName: 'auth_invites',
  properties: {
    id: { type: 'string', primary: true },
    email: { type: 'string', length: 255 },
    roleId: { type: 'number' },
    tenantId: { type: 'string', length: 64 },
    token: { type: 'string', length: 255, unique: true },
    invitedBy: { type: 'string', length: 64 },
    status: { type: 'string', length: 20, default: 'pending' },
    expiresAt: { type: 'datetime' },
    createdAt: { type: 'datetime', defaultRaw: 'now()' },
    fullName: { type: 'string', length: 255, nullable: true },
  },
});

export class PasswordResetRecord {
  id!: string;
  userId!: string;
  token!: string;
  method!: string;
  code!: string | null;
  used!: boolean;
  expiresAt!: Date;
  createdAt!: Date;
}

export const PasswordResetRecordSchema = new EntitySchema<PasswordResetRecord>({
  class: PasswordResetRecord,
  tableName: 'auth_password_resets',
  properties: {
    id: { type: 'string', primary: true },
    userId: { type: 'string', length: 64 },
    token: { type: 'string', length: 255, unique: true },
    method: { type: 'string', length: 10 },
    code: { type: 'string', length: 10, nullable: true },
    used: { type: 'boolean', default: false },
    expiresAt: { type: 'datetime' },
    createdAt: { type: 'datetime', defaultRaw: 'now()' },
  },
});
