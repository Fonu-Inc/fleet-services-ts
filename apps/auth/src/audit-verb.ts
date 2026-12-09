/**
 * Create / update / delete, read off the last segment of an action
 * (`organization.user.removed` → removed → delete). The patterns are Postgres
 * and JavaScript compatible, so the database filter and the in-memory one
 * classify alike. Earlier verbs win: a segment matching create is never an
 * update, which is what the lookaheads say.
 */
export const AUDIT_VERBS = ['create', 'update', 'delete'] as const;
export type AuditVerb = (typeof AUDIT_VERBS)[number];

const STEMS: Record<AuditVerb, string> = {
  create: 'creat|add|invit|register|upload',
  update: 'updat|edit|chang|assign|enabl|disabl|verif|approv|renam|resen|reject|suspend|reinstat|resolv|set',
  delete: 'delet|remov|revok|terminat|archiv|cancel',
};

function lastSegmentPattern(verb: AuditVerb): string {
  const earlier = AUDIT_VERBS.slice(0, AUDIT_VERBS.indexOf(verb)).map((v) => STEMS[v]);
  const exclude = earlier.length ? `(?![^.]*(${earlier.join('|')}))` : '';
  return `(^|\\.)${exclude}[^.]*(${STEMS[verb]})[^.]*$`;
}

export const AUDIT_VERB_PATTERNS: Record<AuditVerb, string> = {
  create: lastSegmentPattern('create'),
  update: lastSegmentPattern('update'),
  delete: lastSegmentPattern('delete'),
};

export function isAuditVerb(value: unknown): value is AuditVerb {
  return typeof value === 'string' && (AUDIT_VERBS as readonly string[]).includes(value);
}

export function auditVerbOf(action: string): AuditVerb | null {
  const lower = action.toLowerCase();
  return AUDIT_VERBS.find((verb) => new RegExp(AUDIT_VERB_PATTERNS[verb]).test(lower)) ?? null;
}
