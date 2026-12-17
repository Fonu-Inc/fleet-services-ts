import { EntitySchema } from '@mikro-orm/core';

/* ── Onboarding Applications ─────────────────────────── */

export class OnboardingApplicationRecord {
  billingEmail?: string | null;
  billingEmailVerifiedAt?: Date | null;
  stage?: string | null;
  m2mPlanCode?: string | null;
  billingCycle?: string;
  rcNumber?: string | null;
  taxIdentificationNumber?: string | null;
  identificationType?: string | null;
  identificationNumber?: string | null;
  setupLinkStatus?: string | null;
  setupLinkSentAt?: Date | null;
  setupLinkError?: string | null;
  setupLinkAttempts?: number;
  telecomMasterNumberType?: string | null;
  telecomMasterMsisdn?: string | null;
  paymentNotifiedAt?: Date | null;
  paymentNoticeError?: string | null;
  paymentNoticeAttempts?: number;
  paymentNoticeAttemptedAt?: Date | null;
  id!: string;
  reference!: string;
  tokenHash!: string;
  previousTokenHash?: string | null;
  applicantType!: string;
  organizationName!: string;
  businessEmail!: string;
  organizationPhone!: string;
  contactFullName!: string;
  contactFirstName?: string | null;
  contactMiddleName?: string | null;
  contactLastName?: string | null;
  contactRole!: string | null;
  streetAddress!: string;
  lga?: string | null;
  city!: string;
  state!: string;
  emailVerifiedAt!: Date | null;
  phoneVerifiedAt!: Date | null;
  status!: string;
  submittedAt!: Date | null;
  reviewedBy!: string | null;
  reviewedAt!: Date | null;
  decisionReason!: string | null;
  tenantId!: string | null;
  returningCustomer?: boolean;
  fulfilment?: Record<string, unknown> | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export const OnboardingApplicationRecordSchema =
  new EntitySchema<OnboardingApplicationRecord>({
    class: OnboardingApplicationRecord,
    tableName: 'onboarding_applications',
    properties: {
      id: { type: 'string', primary: true },
      reference: { type: 'string', length: 32, unique: true },
      tokenHash: { fieldName: 'token_hash', type: 'string', length: 128, unique: true },
      previousTokenHash: { fieldName: 'previous_token_hash', type: 'string', length: 128, nullable: true },
      setupLinkStatus: { fieldName: 'setup_link_status', type: 'string', length: 16, nullable: true },
      setupLinkSentAt: { fieldName: 'setup_link_sent_at', type: 'datetime', nullable: true },
      setupLinkError: { fieldName: 'setup_link_error', type: 'text', nullable: true },
      setupLinkAttempts: { fieldName: 'setup_link_attempts', type: 'number', default: 0 },
      telecomMasterNumberType: { fieldName: 'telecom_master_number_type', type: 'string', length: 16, nullable: true },
      telecomMasterMsisdn: { fieldName: 'telecom_master_msisdn', type: 'string', length: 32, nullable: true },
      paymentNotifiedAt: { fieldName: 'payment_notified_at', type: 'datetime', nullable: true },
      paymentNoticeError: { fieldName: 'last_notice_error', type: 'text', nullable: true },
      paymentNoticeAttempts: { fieldName: 'notice_attempts', type: 'number', default: 0 },
      paymentNoticeAttemptedAt: { fieldName: 'last_notice_attempt_at', type: 'datetime', nullable: true },
      applicantType: { fieldName: 'applicant_type', type: 'string', length: 32 },
      organizationName: { fieldName: 'organization_name', type: 'string', length: 160 },
      businessEmail: { fieldName: 'business_email', type: 'string', length: 254, index: true },
      organizationPhone: { fieldName: 'organization_phone', type: 'string', length: 20 },
      contactFullName: { fieldName: 'contact_full_name', type: 'string', length: 80 },
      contactFirstName: { fieldName: 'contact_first_name', type: 'string', length: 40, nullable: true },
      contactMiddleName: { fieldName: 'contact_middle_name', type: 'string', length: 40, nullable: true },
      contactLastName: { fieldName: 'contact_last_name', type: 'string', length: 40, nullable: true },
      contactRole: { fieldName: 'contact_role', type: 'string', length: 80, nullable: true },
      lga: { type: 'string', length: 80, nullable: true },
      rcNumber: { fieldName: 'rc_number', type: 'string', length: 20, nullable: true, index: true },
      taxIdentificationNumber: { fieldName: 'tax_identification_number', type: 'string', length: 24, nullable: true, index: true },
      identificationType: { fieldName: 'identification_type', type: 'string', length: 32, nullable: true },
      identificationNumber: { fieldName: 'identification_number', type: 'string', length: 24, nullable: true, index: true },
      m2mPlanCode: { fieldName: 'm2m_plan_code', type: 'string', length: 64, nullable: true },
      billingCycle: { fieldName: 'billing_cycle', type: 'string', length: 16, default: 'annual' },
      billingEmail: { fieldName: 'billing_email', type: 'string', length: 254, nullable: true },
      billingEmailVerifiedAt: { fieldName: 'billing_email_verified_at', type: 'datetime', nullable: true },
      streetAddress: { fieldName: 'street_address', type: 'string', length: 200 },
      city: { type: 'string', length: 80 },
      state: { type: 'string', length: 64 },
      emailVerifiedAt: { fieldName: 'email_verified_at', type: 'datetime', nullable: true },
      phoneVerifiedAt: { fieldName: 'phone_verified_at', type: 'datetime', nullable: true },
      status: { type: 'string', length: 32, default: 'draft', index: true },
      stage: { type: 'string', length: 32, default: 'application', index: true },
      submittedAt: { fieldName: 'submitted_at', type: 'datetime', nullable: true },
      reviewedBy: { fieldName: 'reviewed_by', type: 'string', length: 64, nullable: true },
      reviewedAt: { fieldName: 'reviewed_at', type: 'datetime', nullable: true },
      decisionReason: { fieldName: 'decision_reason', type: 'text', nullable: true },
      tenantId: { fieldName: 'tenant_id', type: 'string', length: 64, nullable: true },
      returningCustomer: { fieldName: 'returning_customer', type: 'boolean', default: false },
      fulfilment: { type: 'json', nullable: true },
      createdAt: { fieldName: 'created_at', type: 'datetime', defaultRaw: 'now()' },
      updatedAt: { fieldName: 'updated_at', type: 'datetime', onUpdate: () => new Date(), defaultRaw: 'now()' },
    },
  });

export class OnboardingApplicationVehicleRecord {
  id!: string;
  applicationId!: string;
  registrationNumber!: string;
  vehicleType!: string;
  make!: string;
  model!: string;
  year!: number | null;
  engineNumber!: string | null;
  chassisNumber!: string | null;
  color!: string | null;
  engineCapacity!: string | null;
  odometerReading!: number | null;
  purchaseType!: string | null;
  purchaseTypeOther!: string | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export const OnboardingApplicationVehicleRecordSchema =
  new EntitySchema<OnboardingApplicationVehicleRecord>({
    class: OnboardingApplicationVehicleRecord,
    tableName: 'onboarding_application_vehicles',
    properties: {
      id: { type: 'string', primary: true },
      applicationId: { fieldName: 'application_id', type: 'string', length: 64, index: true },
      registrationNumber: { fieldName: 'registration_number', type: 'string', length: 20 },
      vehicleType: { fieldName: 'vehicle_type', type: 'string', length: 32 },
      make: { type: 'string', length: 80 },
      model: { type: 'string', length: 80 },
      year: { type: 'number', nullable: true },
      engineNumber: { fieldName: 'engine_number', type: 'string', length: 64, nullable: true },
      chassisNumber: { fieldName: 'chassis_number', type: 'string', length: 64, nullable: true },
      color: { type: 'string', length: 40, nullable: true },
      engineCapacity: { fieldName: 'engine_capacity', type: 'string', length: 32, nullable: true },
      odometerReading: { fieldName: 'odometer_reading', type: 'number', nullable: true },
      purchaseType: { fieldName: 'purchase_type', type: 'string', length: 32, nullable: true },
      purchaseTypeOther: { fieldName: 'purchase_type_other', type: 'string', length: 120, nullable: true },
      createdAt: { fieldName: 'created_at', type: 'datetime', defaultRaw: 'now()' },
      updatedAt: { fieldName: 'updated_at', type: 'datetime', onUpdate: () => new Date(), defaultRaw: 'now()' },
    },
  });

export class OnboardingDeviceRequestRecord {
  id!: string;
  applicationId!: string;
  quantity!: number;
  useCase!: string;
  notes!: string | null;
  confirmedAvailableQuantity!: number | null;
  deviceModelId!: string | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export const OnboardingDeviceRequestRecordSchema =
  new EntitySchema<OnboardingDeviceRequestRecord>({
    class: OnboardingDeviceRequestRecord,
    tableName: 'onboarding_device_requests',
    properties: {
      id: { type: 'string', primary: true },
      applicationId: { fieldName: 'application_id', type: 'string', length: 64, index: true },
      quantity: { type: 'number', default: 1 },
      useCase: { fieldName: 'use_case', type: 'text' },
      notes: { type: 'text', nullable: true },
      deviceModelId: { fieldName: 'device_model_id', type: 'string', length: 255, nullable: true },
      confirmedAvailableQuantity: { fieldName: 'confirmed_available_quantity', type: 'number', nullable: true },
      createdAt: { fieldName: 'created_at', type: 'datetime', defaultRaw: 'now()' },
      updatedAt: { fieldName: 'updated_at', type: 'datetime', onUpdate: () => new Date(), defaultRaw: 'now()' },
    },
  });

export class OnboardingApplicationDocumentRecord {
  fileHash?: string | null;
  id!: string;
  applicationId!: string;
  vehicleId!: string | null;
  tenantId!: string | null;
  documentType!: string;
  documentName!: string;
  fileKey!: string;
  fileSize!: number;
  mimeType!: string;
  status!: string;
  rejectionReason!: string | null;
  reviewedBy!: string | null;
  reviewedAt!: Date | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export const OnboardingApplicationDocumentRecordSchema =
  new EntitySchema<OnboardingApplicationDocumentRecord>({
    class: OnboardingApplicationDocumentRecord,
    tableName: 'onboarding_application_documents',
    properties: {
      id: { type: 'string', primary: true },
      applicationId: { fieldName: 'application_id', type: 'string', length: 64, index: true },
      vehicleId: { fieldName: 'vehicle_id', type: 'string', length: 64, nullable: true, index: true },
      tenantId: { fieldName: 'tenant_id', type: 'string', length: 64, nullable: true, index: true },
      documentType: { fieldName: 'document_type', type: 'string', length: 64 },
      documentName: { fieldName: 'document_name', type: 'string', length: 255 },
      fileKey: { fieldName: 'file_key', type: 'string', length: 512 },
      fileHash: { fieldName: 'file_hash', type: 'string', length: 64, nullable: true, index: true },
      fileSize: { fieldName: 'file_size', type: 'number', default: 0 },
      mimeType: { fieldName: 'mime_type', type: 'string', length: 100 },
      status: { type: 'string', length: 32, default: 'pending' },
      rejectionReason: { fieldName: 'rejection_reason', type: 'string', length: 1000, nullable: true },
      reviewedBy: { fieldName: 'reviewed_by', type: 'string', length: 64, nullable: true },
      reviewedAt: { fieldName: 'reviewed_at', type: 'datetime', nullable: true },
      createdAt: { fieldName: 'created_at', type: 'datetime', defaultRaw: 'now()' },
      updatedAt: { fieldName: 'updated_at', type: 'datetime', onUpdate: () => new Date(), defaultRaw: 'now()' },
    },
  });

export class OnboardingVerificationCodeRecord {
  id!: string;
  applicationId!: string;
  channel!: string;
  codeHash!: string;
  destination!: string;
  attempts!: number;
  consumedAt!: Date | null;
  expiresAt!: Date;
  createdAt!: Date;
}

export const OnboardingVerificationCodeRecordSchema =
  new EntitySchema<OnboardingVerificationCodeRecord>({
    class: OnboardingVerificationCodeRecord,
    tableName: 'onboarding_verification_codes',
    properties: {
      id: { type: 'string', primary: true },
      applicationId: { fieldName: 'application_id', type: 'string', length: 64, index: true },
      channel: { type: 'string', length: 16 },
      codeHash: { fieldName: 'code_hash', type: 'string', length: 128 },
      destination: { type: 'string', length: 254 },
      attempts: { type: 'number', default: 0 },
      consumedAt: { fieldName: 'consumed_at', type: 'datetime', nullable: true },
      expiresAt: { fieldName: 'expires_at', type: 'datetime' },
      createdAt: { fieldName: 'created_at', type: 'datetime', defaultRaw: 'now()' },
    },
  });

/* ── M2M Licence Plans ──────────────────────────────── */

export class M2mLicensePlanRecord {
  id!: string;
  code!: string;
  name!: string;
  description!: string;
  perDeviceYear1Ngn!: number | null;
  perDeviceRenewalNgn!: number | null;
  perDeviceMonthlyNgn!: number | null;
  validityDays!: number;
  monthlyValidityDays!: number;
  components!: string[] | null;
  lastPriceChangedAt!: Date | null;
  sortOrder!: number;
  isActive!: boolean;
  isDraft!: boolean;
  annualDiscountPercent!: number | string | null;
  includedDataMb!: number | null;
  allowDataTopUp!: boolean;
  gracePeriodDays!: number | null;
  allowAutoRenewal!: boolean;
  reminderIntervalDays!: number | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export const M2mLicensePlanRecordSchema =
  new EntitySchema<M2mLicensePlanRecord>({
    class: M2mLicensePlanRecord,
    tableName: 'm2m_license_plans',
    properties: {
      id: { type: 'string', primary: true },
      code: { type: 'string', length: 64, unique: true },
      name: { type: 'string', length: 120 },
      description: { type: 'string', length: 255 },
      perDeviceYear1Ngn: { fieldName: 'per_device_year1_ngn', type: 'number', nullable: true },
      perDeviceRenewalNgn: { fieldName: 'per_device_renewal_ngn', type: 'number', nullable: true },
      perDeviceMonthlyNgn: { fieldName: 'per_device_monthly_ngn', type: 'number', nullable: true },
      validityDays: { fieldName: 'validity_days', type: 'number', default: 365 },
      monthlyValidityDays: { fieldName: 'monthly_validity_days', type: 'number', default: 30 },
      components: { fieldName: 'components', type: 'json', nullable: true },
      lastPriceChangedAt: { fieldName: 'last_price_changed_at', type: 'datetime', nullable: true },
      sortOrder: { fieldName: 'sort_order', type: 'number', default: 0 },
      isActive: { fieldName: 'is_active', type: 'boolean', default: true },
      isDraft: { fieldName: 'is_draft', type: 'boolean', default: false },
      annualDiscountPercent: { fieldName: 'annual_discount_percent', type: 'decimal', precision: 5, scale: 2, nullable: true },
      includedDataMb: { fieldName: 'included_data_mb', type: 'number', nullable: true },
      allowDataTopUp: { fieldName: 'allow_data_top_up', type: 'boolean', default: false },
      gracePeriodDays: { fieldName: 'grace_period_days', type: 'number', nullable: true },
      allowAutoRenewal: { fieldName: 'allow_auto_renewal', type: 'boolean', default: true },
      reminderIntervalDays: { fieldName: 'reminder_interval_days', type: 'number', nullable: true },
      createdAt: { fieldName: 'created_at', type: 'datetime', defaultRaw: 'now()' },
      updatedAt: { fieldName: 'updated_at', type: 'datetime', onUpdate: () => new Date(), defaultRaw: 'now()' },
    },
  });

/* ── Billing price history and settings ─────────────── */

export class BillingPriceChangeRecord {
  id!: string;
  itemType!: string;
  itemRef!: string;
  field!: string;
  oldPriceNgn!: number;
  newPriceNgn!: number;
  effectiveDate!: string;
  reason!: string;
  changedByUserId!: string;
  changedByName!: string;
  createdAt!: Date;
}

export const BillingPriceChangeRecordSchema =
  new EntitySchema<BillingPriceChangeRecord>({
    class: BillingPriceChangeRecord,
    tableName: 'billing_price_changes',
    properties: {
      id: { type: 'string', primary: true },
      itemType: { fieldName: 'item_type', type: 'string', length: 32 },
      itemRef: { fieldName: 'item_ref', type: 'string', length: 64 },
      field: { type: 'string', length: 32 },
      oldPriceNgn: { fieldName: 'old_price_ngn', type: 'number' },
      newPriceNgn: { fieldName: 'new_price_ngn', type: 'number' },
      effectiveDate: { fieldName: 'effective_date', type: 'string', columnType: 'date' },
      reason: { type: 'string', length: 500 },
      changedByUserId: { fieldName: 'changed_by_user_id', type: 'string', length: 64 },
      changedByName: { fieldName: 'changed_by_name', type: 'string', length: 160 },
      createdAt: { fieldName: 'created_at', type: 'datetime', defaultRaw: 'now()' },
    },
  });

export class BillingSettingRecord {
  key!: string;
  valueJson!: unknown;
  updatedAt!: Date;
  updatedBy!: string | null;
}

export const BillingSettingRecordSchema = new EntitySchema<BillingSettingRecord>({
  class: BillingSettingRecord,
  tableName: 'billing_settings',
  properties: {
    key: { type: 'string', primary: true, length: 64 },
    valueJson: { fieldName: 'value_json', type: 'json' },
    updatedAt: { fieldName: 'updated_at', type: 'datetime', defaultRaw: 'now()' },
    updatedBy: { fieldName: 'updated_by', type: 'string', length: 64, nullable: true },
  },
});

/* ── Indemnity Agreement ────────────────────────────── */

export class IndemnityTemplateRecord {
  id!: string;
  version!: string;
  title!: string;
  body!: string;
  bodyHash!: string;
  isActive!: boolean;
  createdAt!: Date;
}

export const IndemnityTemplateRecordSchema =
  new EntitySchema<IndemnityTemplateRecord>({
    class: IndemnityTemplateRecord,
    tableName: 'onboarding_indemnity_templates',
    properties: {
      id: { type: 'string', primary: true },
      version: { type: 'string', length: 32, unique: true },
      title: { type: 'string', length: 160 },
      body: { type: 'text' },
      bodyHash: { fieldName: 'body_hash', type: 'string', length: 64 },
      isActive: { fieldName: 'is_active', type: 'boolean', default: true },
      createdAt: { fieldName: 'created_at', type: 'datetime', defaultRaw: 'now()' },
    },
  });

export class IndemnitySignatureRecord {
  id!: string;
  applicationId!: string;
  templateVersion!: string;
  templateHash!: string;
  signerName!: string;
  method!: string;
  fileKey!: string;
  mimeType!: string;
  ipAddress!: string | null;
  userAgent!: string | null;
  signedAt!: Date;
}

export const IndemnitySignatureRecordSchema =
  new EntitySchema<IndemnitySignatureRecord>({
    class: IndemnitySignatureRecord,
    tableName: 'onboarding_indemnity_signatures',
    properties: {
      id: { type: 'string', primary: true },
      applicationId: { fieldName: 'application_id', type: 'string', length: 64, unique: true },
      templateVersion: { fieldName: 'template_version', type: 'string', length: 32 },
      templateHash: { fieldName: 'template_hash', type: 'string', length: 64 },
      signerName: { fieldName: 'signer_name', type: 'string', length: 160 },
      method: { type: 'string', length: 16 },
      fileKey: { fieldName: 'file_key', type: 'string', length: 512 },
      mimeType: { fieldName: 'mime_type', type: 'string', length: 100 },
      ipAddress: { fieldName: 'ip_address', type: 'string', length: 64, nullable: true },
      userAgent: { fieldName: 'user_agent', type: 'string', length: 512, nullable: true },
      signedAt: { fieldName: 'signed_at', type: 'datetime', defaultRaw: 'now()' },
    },
  });

/* ── Identity Claims ────────────────────────────────── */

export class OnboardingIdentityClaimRecord {
  id!: string;
  applicationId!: string;
  claimType!: string;
  claimValue!: string;
  createdAt!: Date;
}

export const OnboardingIdentityClaimRecordSchema =
  new EntitySchema<OnboardingIdentityClaimRecord>({
    class: OnboardingIdentityClaimRecord,
    tableName: 'onboarding_identity_claims',
    properties: {
      id: { type: 'string', primary: true },
      applicationId: { fieldName: 'application_id', type: 'string', length: 64, index: true },
      claimType: { fieldName: 'claim_type', type: 'string', length: 40, index: true },
      claimValue: { fieldName: 'claim_value', type: 'string', length: 128, index: true },
      createdAt: { fieldName: 'created_at', type: 'datetime', defaultRaw: 'now()' },
    },
  });

/* ── Verification Results ───────────────────────────── */

export class OnboardingVerificationResultRecord {
  id!: string;
  applicationId!: string;
  check!: string;
  verdict!: string;
  reference!: string;
  summary!: string;
  fields!: unknown;
  provider!: string;
  checkedAt!: Date;
}

export const OnboardingVerificationResultRecordSchema =
  new EntitySchema<OnboardingVerificationResultRecord>({
    class: OnboardingVerificationResultRecord,
    tableName: 'onboarding_verification_results',
    properties: {
      id: { type: 'string', primary: true },
      applicationId: { fieldName: 'application_id', type: 'string', length: 64, index: true },
      check: { type: 'string', length: 40 },
      verdict: { type: 'string', length: 20 },
      reference: { type: 'string', length: 128 },
      summary: { type: 'text' },
      fields: { type: 'json' },
      provider: { type: 'string', length: 40 },
      checkedAt: { fieldName: 'checked_at', type: 'datetime', defaultRaw: 'now()' },
    },
  });

/* ── Onboarding Payments ────────────────────────────── */

export class OnboardingPaymentRecord {
  id!: string;
  applicationId!: string;
  tenantId!: string | null;
  reference!: string;
  provider!: string;
  amountKobo!: number;
  authorizationUrl!: string | null;
  billingEmail!: string;
  planCode!: string;
  deviceCount!: number;
  orderSummary!: Record<string, unknown> | null;
  quotationId!: string | null;
  invoiceId!: string | null;
  method!: string | null;
  customerName!: string | null;
  note!: string | null;
  autoReconciled!: boolean;
  status!: string;
  paidAt!: Date | null;
  receivedAmountKobo!: number | null;
  receivedCurrency!: string | null;
  reviewOutcome!: string | null;
  reviewNote!: string | null;
  reviewedBy!: string | null;
  reviewedAt!: Date | null;
  refundedAt!: Date | null;
  refundReference!: string | null;
  refundError!: string | null;
  refundPendingAt!: Date | null;
  refundNote!: string | null;
  refundRequestedBy!: string | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export const OnboardingPaymentRecordSchema =
  new EntitySchema<OnboardingPaymentRecord>({
    class: OnboardingPaymentRecord,
    tableName: 'onboarding_payments',
    properties: {
      id: { type: 'string', primary: true },
      applicationId: { fieldName: 'application_id', type: 'string', length: 64, index: true },
      tenantId: { fieldName: 'tenant_id', type: 'string', length: 64, nullable: true, index: true },
      reference: { type: 'string', length: 64, unique: true },
      provider: { type: 'string', length: 40 },
      amountKobo: { fieldName: 'amount_kobo', type: 'bigint' },
      authorizationUrl: { fieldName: 'authorization_url', type: 'text', nullable: true },
      billingEmail: { fieldName: 'billing_email', type: 'string', length: 254 },
      planCode: { fieldName: 'plan_code', type: 'string', length: 64 },
      deviceCount: { fieldName: 'device_count', type: 'number' },
      orderSummary: { fieldName: 'order_summary', type: 'json', nullable: true },
      quotationId: { fieldName: 'quotation_id', type: 'string', length: 64, nullable: true, index: true },
      invoiceId: { fieldName: 'invoice_id', type: 'string', length: 64, nullable: true, index: true },
      method: { type: 'string', length: 20, nullable: true },
      customerName: { fieldName: 'customer_name', type: 'string', length: 200, nullable: true },
      note: { type: 'text', nullable: true },
      autoReconciled: { fieldName: 'auto_reconciled', type: 'boolean', default: true },
      status: { type: 'string', length: 20, default: 'pending', index: true },
      paidAt: { fieldName: 'paid_at', type: 'datetime', nullable: true },
      receivedAmountKobo: { fieldName: 'received_amount_kobo', type: 'bigint', nullable: true },
      receivedCurrency: { fieldName: 'received_currency', type: 'string', length: 8, nullable: true },
      reviewOutcome: { fieldName: 'review_outcome', type: 'string', length: 20, nullable: true },
      reviewNote: { fieldName: 'review_note', type: 'text', nullable: true },
      reviewedBy: { fieldName: 'reviewed_by', type: 'string', length: 64, nullable: true },
      reviewedAt: { fieldName: 'reviewed_at', type: 'datetime', nullable: true },
      refundedAt: { fieldName: 'refunded_at', type: 'datetime', nullable: true },
      refundReference: { fieldName: 'refund_reference', type: 'string', length: 64, nullable: true },
      refundError: { fieldName: 'refund_error', type: 'text', nullable: true },
      refundPendingAt: { fieldName: 'refund_pending_at', type: 'datetime', nullable: true },
      refundNote: { fieldName: 'refund_note', type: 'string', length: 500, nullable: true },
      refundRequestedBy: { fieldName: 'refund_requested_by', type: 'string', length: 64, nullable: true },
      createdAt: { fieldName: 'created_at', type: 'datetime', defaultRaw: 'now()' },
      updatedAt: { fieldName: 'updated_at', type: 'datetime', onUpdate: () => new Date(), defaultRaw: 'now()' },
    },
  });
