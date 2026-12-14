import { EntitySchema } from '@mikro-orm/core';

export class SystemTenantOnboardingRecord {
  id!: string;
  tenantId!: string;
  invitedEmail!: string;
  organizationType!: string;
  bootstrapRole!: string;
  status!: string;
  company!: Record<string, unknown>;
  subscription!: Record<string, unknown>;
  deviceProvisioning!: Record<string, unknown>;
  simAssignment!: Record<string, unknown>;
  features!: Record<string, unknown>;
  createdByUserId!: string;
  onboardingCompletedAt!: Date | null;
  paymentReference!: string | null;
  subscriptionActivatedAt!: Date | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export const SystemTenantOnboardingRecordSchema =
  new EntitySchema<SystemTenantOnboardingRecord>({
    class: SystemTenantOnboardingRecord,
    tableName: 'system_tenant_onboardings',
    properties: {
      id: { type: 'string', primary: true },
      tenantId: {
        fieldName: 'tenant_id',
        type: 'string',
        length: 64,
        unique: true,
        index: true,
      },
      invitedEmail: {
        fieldName: 'invited_email',
        type: 'string',
        length: 255,
        index: true,
      },
      organizationType: {
        fieldName: 'organization_type',
        type: 'string',
        length: 64,
      },
      bootstrapRole: {
        fieldName: 'bootstrap_role',
        type: 'string',
        length: 64,
      },
      status: { type: 'string', length: 32, default: 'pending_activation' },
      company: { type: 'json' },
      subscription: { type: 'json' },
      deviceProvisioning: { fieldName: 'device_provisioning', type: 'json' },
      simAssignment: { fieldName: 'sim_assignment', type: 'json' },
      features: { type: 'json' },
      createdByUserId: {
        fieldName: 'created_by_user_id',
        type: 'string',
        length: 64,
      },
      onboardingCompletedAt: {
        fieldName: 'onboarding_completed_at',
        type: 'datetime',
        nullable: true,
      },
      paymentReference: {
        fieldName: 'payment_reference',
        type: 'string',
        length: 255,
        nullable: true,
      },
      subscriptionActivatedAt: {
        fieldName: 'subscription_activated_at',
        type: 'datetime',
        nullable: true,
      },
      createdAt: {
        fieldName: 'created_at',
        type: 'datetime',
        defaultRaw: 'now()',
      },
      updatedAt: {
        fieldName: 'updated_at',
        type: 'datetime',
        defaultRaw: 'now()',
      },
    },
  });

export class TenantBusinessInfoRecord {
  tenantId!: string;
  companyName!: string;
  registrationNumber!: string | null;
  taxId!: string | null;
  businessType!: string | null;
  industry!: string | null;
  addressLine1!: string | null;
  addressLine2!: string | null;
  city!: string | null;
  state!: string | null;
  postalCode!: string | null;
  country!: string | null;
  phone!: string | null;
  email!: string | null;
  billingEmail!: string | null;
  website!: string | null;
  yearEstablished!: number | null;
  numberOfEmployees!: number | null;
  verificationStatus!: string;
  verifiedAt!: Date | null;
  updatedAt!: Date;
}

export const TenantBusinessInfoRecordSchema =
  new EntitySchema<TenantBusinessInfoRecord>({
    class: TenantBusinessInfoRecord,
    tableName: 'tenant_business_info',
    properties: {
      tenantId: { fieldName: 'tenant_id', type: 'string', length: 64, primary: true },
      companyName: { fieldName: 'company_name', type: 'string', length: 255 },
      registrationNumber: { fieldName: 'registration_number', type: 'string', length: 128, nullable: true },
      taxId: { fieldName: 'tax_id', type: 'string', length: 128, nullable: true },
      businessType: { fieldName: 'business_type', type: 'string', length: 64, nullable: true },
      industry: { type: 'string', length: 128, nullable: true },
      addressLine1: { fieldName: 'address_line1', type: 'string', length: 255, nullable: true },
      addressLine2: { fieldName: 'address_line2', type: 'string', length: 255, nullable: true },
      city: { type: 'string', length: 128, nullable: true },
      state: { type: 'string', length: 128, nullable: true },
      postalCode: { fieldName: 'postal_code', type: 'string', length: 32, nullable: true },
      country: { type: 'string', length: 64, nullable: true },
      phone: { type: 'string', length: 32, nullable: true },
      email: { type: 'string', length: 255, nullable: true },
      billingEmail: { fieldName: 'billing_email', type: 'string', length: 255, nullable: true },
      website: { type: 'string', length: 255, nullable: true },
      yearEstablished: { fieldName: 'year_established', type: 'number', nullable: true },
      numberOfEmployees: { fieldName: 'number_of_employees', type: 'number', nullable: true },
      verificationStatus: { fieldName: 'verification_status', type: 'string', length: 32, default: 'pending' },
      verifiedAt: { fieldName: 'verified_at', type: 'datetime', nullable: true },
      updatedAt: { fieldName: 'updated_at', type: 'datetime', onUpdate: () => new Date(), defaultRaw: 'now()' },
    },
  });

export class TenantKycDocumentRecord {
  id!: string;
  tenantId!: string;
  documentType!: string;
  documentName!: string;
  fileKey!: string;
  fileSize!: number;
  status!: string;
  reviewedBy!: string | null;
  reviewedAt!: Date | null;
  rejectionReason!: string | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export const TenantKycDocumentRecordSchema =
  new EntitySchema<TenantKycDocumentRecord>({
    class: TenantKycDocumentRecord,
    tableName: 'tenant_kyc_documents',
    properties: {
      id: { type: 'string', primary: true },
      tenantId: { fieldName: 'tenant_id', type: 'string', length: 64, index: true },
      documentType: { fieldName: 'document_type', type: 'string', length: 64 },
      documentName: { fieldName: 'document_name', type: 'string', length: 255 },
      fileKey: { fieldName: 'file_key', type: 'string', length: 512 },
      fileSize: { fieldName: 'file_size', type: 'number', default: 0 },
      status: { type: 'string', length: 32, default: 'pending', index: true },
      reviewedBy: { fieldName: 'reviewed_by', type: 'string', length: 64, nullable: true },
      reviewedAt: { fieldName: 'reviewed_at', type: 'datetime', nullable: true },
      rejectionReason: { fieldName: 'rejection_reason', type: 'string', length: 1000, nullable: true },
      createdAt: { fieldName: 'created_at', type: 'datetime', defaultRaw: 'now()' },
      updatedAt: { fieldName: 'updated_at', type: 'datetime', onUpdate: () => new Date(), defaultRaw: 'now()' },
    },
  });
