export const AUDIT_CATEGORIES = [
  'security',
  'sim',
  'kyc',
  'billing',
  'webhook',
  'api_key',
  'tenant',
  'device',
  'other',
] as const;
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

export const AUDIT_SEVERITIES = ['info', 'low', 'medium', 'high', 'critical'] as const;
export type AuditSeverity = (typeof AUDIT_SEVERITIES)[number];

/** Whether the attempted action went through. A staff member rejecting something is a success. */
export const AUDIT_OUTCOMES = ['success', 'failure'] as const;
export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];

/**
 * How long the audit trail is kept: seven years, the NCC requirement. Nothing
 * purges activity_logs (its append-only trigger refuses deletes), so this is a
 * floor the platform meets, reported rather than configured.
 */
export const AUDIT_LOG_RETENTION_DAYS = 2555;

/** Audit tabs on the admin screen, each a set of categories. */
export const AUDIT_VIEW_CATEGORIES: Record<string, readonly AuditCategory[]> = {
  security: ['security', 'api_key'],
  sim: ['sim'],
};

export type AuditClassification = {
  category: AuditCategory;
  severity: AuditSeverity;
  outcome: AuditOutcome;
};

const has = (text: string, pattern: RegExp) => pattern.test(text);

// Matched on whole dot/underscore-separated words so "sim" never matches "simulate".
const word = (alternatives: string) => new RegExp(`(^|[._ ])(${alternatives})([._ ]|$)`);

const CATEGORY_RULES: Array<[AuditCategory, RegExp]> = [
  ['sim', word('sims?|sim_request|sim_batch|telecom_master|msisdn|iccid')],
  ['kyc', word('kyc|kyb')],
  ['billing', /invoice|payment|wallet|billing|subscription|pricing|refund|quotation|top_up/],
  ['webhook', /webhook/],
  ['api_key', /api_key|credentials/],
  ['device', /device|geofence|firmware|installation|gps/],
  [
    'security',
    /login|logged_in|logged_out|logout|session|password|two_factor|mfa|role|permission|security|blocked|ip_|auto_block|exported|export_/,
  ],
  ['tenant', /tenant|user|organi[sz]ation|admin|invite|profile|onboarding/],
];

const FAILURE = word(
  '[a-z]*_?failed|failure|error|errored|denied|unauthori[sz]ed|refused',
);

// First match wins; checked on the action alone.
const SEVERITY_RULES: Array<[AuditSeverity, RegExp]> = [
  ['critical', /breach|compromis|hijack|tamper|audit_logging_disabled/],
  [
    'high',
    /auto_blocked|(^|[._])ip[._]blocked|two_factor\.disabled|credentials_changed|staff_role|role_changed|tenant_role|permission|system\.security|tenant\.(deleted|terminated)|tenant\.terminated|system\.admin\.deleted/,
  ],
  [
    'medium',
    /delete|deleted|suspend|terminat|deactivat|decommission|reject|revoked|unblocked|blocked|cancel|export|password|account_status_changed|removed/,
  ],
  [
    'low',
    /updated|changed|edit|configure|reassigned|unassigned|assigned|reinstated|resent|retried|settings|status/,
  ],
];

/**
 * The category, severity and outcome stored with an audit entry.
 *
 * Decided once, at write time and on the server, so every reader and every
 * filter sees the same answer. A call site that knows better passes its own.
 */
export function classifyAuditAction(action: string, entityType = ''): AuditClassification {
  const name = action.toLowerCase();
  const subject = `${name} ${entityType.toLowerCase()}`;
  const category = CATEGORY_RULES.find(([, pattern]) => has(subject, pattern))?.[0] ?? 'other';
  const outcome: AuditOutcome = has(name, FAILURE) ? 'failure' : 'success';

  let severity = SEVERITY_RULES.find(([, pattern]) => has(name, pattern))?.[0] ?? 'info';
  // A failure is never below medium; a failed security action is high.
  if (outcome === 'failure') {
    const floor: AuditSeverity = category === 'security' ? 'high' : 'medium';
    if (AUDIT_SEVERITIES.indexOf(severity) < AUDIT_SEVERITIES.indexOf(floor)) severity = floor;
  }
  return { category, severity, outcome };
}

export function isAuditCategory(value: unknown): value is AuditCategory {
  return AUDIT_CATEGORIES.includes(value as AuditCategory);
}

export function isAuditSeverity(value: unknown): value is AuditSeverity {
  return AUDIT_SEVERITIES.includes(value as AuditSeverity);
}

export function isAuditOutcome(value: unknown): value is AuditOutcome {
  return AUDIT_OUTCOMES.includes(value as AuditOutcome);
}
