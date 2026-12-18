import { preheader } from './preheader';

/** Used only when the admin Support Preferences email is not available. */
export const SUPPORT_EMAIL = 'support@truckmoov.com';
/** Filled at send time with the admin-set support email. */
export const SUPPORT_EMAIL_PLACEHOLDER = '{{supportEmail}}';

const FONT = "Inter, 'Helvetica Neue', Helvetica, Arial, sans-serif";
const YELLOW = '#F5C518';
const LINK = '#D9A800';
const MUTED = '#6B6B6B';

export type EmailLayoutOptions = {
  title: string;
  subtitle?: string;
  preheader?: string;
  greeting?: string;
  body: string;
  /** Replaces the standard support paragraph; false drops it. */
  support?: string | false;
  /** Replaces "Thank you for choosing FleetPro."; false drops it. */
  thanks?: string | false;
  /** Drops "Best regards" for internal emails. */
  signOff?: boolean;
  /** Small grey text under the sign-off. */
  note?: string;
};

export const DEFAULT_EMAIL_ASSET_BASE_URL = 'https://fleetpro.truckmoov.com/email';

/** Absolute URL of a static email image; EMAIL_ASSET_BASE_URL overrides the host and folder. */
export function emailAssetUrl(file: string): string {
  const base = (process.env.EMAIL_ASSET_BASE_URL?.trim() || DEFAULT_EMAIL_ASSET_BASE_URL).replace(/\/+$/, '');
  return `${base}/${file}`;
}

// Gmail strips SVG and data: URIs, so the lockup is a hosted 2x PNG (544x137) on a transparent background.
const LOGO_FILE = 'fleetpro-lockup@2x.png';
const LOGO_RATIO = 137 / 544;

function logo(scale: 'header' | 'footer'): string {
  const width = scale === 'header' ? 196 : 150;
  const height = Math.round(width * LOGO_RATIO);
  const fallbackSize = scale === 'header' ? 20 : 15;
  return `<img src="${emailAssetUrl(LOGO_FILE)}" width="${width}" height="${height}" alt="FleetPro" style="display:block;width:${width}px;height:${height}px;border:0;outline:none;text-decoration:none;font-family:${FONT};font-size:${fallbackSize}px;line-height:${height}px;font-weight:700;color:#FFFFFF;" />`;
}

const HEADER_STRIPES =
  'linear-gradient(115deg,#000000 0%,#000000 58%,#121212 58%,#121212 68%,#1A1A1A 68%,#1A1A1A 78%,#232323 78%,#232323 88%,#2C2C2C 88%,#2C2C2C 100%)';

export function emailParagraph(html: string): string {
  return `<p style="margin:0 0 16px;">${html}</p>`;
}

/** Bold label line with its content underneath, as in "What We Need:". */
export function emailSection(label: string, html: string): string {
  return `<p style="margin:0 0 16px;"><strong>${label}</strong><br />${html}</p>`;
}

export function emailList(items: string[]): string {
  return `<ul style="margin:0 0 16px;padding-left:20px;">${items.map((item) => `<li style="margin:0 0 4px;">${item}</li>`).join('')}</ul>`;
}

export function emailDetails(rows: Array<[string, string]>): string {
  return emailList(rows.map(([label, value]) => `<strong>${label}:</strong> ${value}`));
}

export function emailButton(label: string, href: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px;"><tr>
<td style="background:${YELLOW};border-radius:999px;box-shadow:0 2px 6px rgba(0,0,0,0.15);"><a href="${href}" style="display:inline-block;padding:12px 22px;font-family:${FONT};font-size:14px;font-weight:600;line-height:20px;color:#000000;text-decoration:none;border-radius:999px;">${label}&nbsp;&#8599;</a></td>
</tr></table>`;
}

export function emailFallbackLink(href: string): string {
  return `<p style="margin:0 0 16px;font-size:12px;line-height:18px;color:${MUTED};word-break:break-all;">If the button doesn't work, copy and paste this link into your browser:<br /><a href="${href}" style="color:${LINK};">${href}</a></p>`;
}

export function emailMeta(html: string): string {
  return `<p style="margin:0 0 12px;font-size:12px;line-height:18px;color:${MUTED};">${html}</p>`;
}

export function emailCode(code: string, caption: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 20px;"><tr><td align="center">
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" style="padding:16px 48px;background:#FFFBEF;border:1px dashed ${YELLOW};border-radius:10px;font-family:${FONT};font-size:32px;line-height:40px;font-weight:700;color:#000000;white-space:nowrap;">${code}</td></tr></table>
<p style="margin:10px 0 0;font-size:12px;color:#333333;">&#9719;&nbsp;${caption}</p>
</td></tr></table>`;
}

export function emailNotice(title: string, html: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px;"><tr>
<td style="padding:12px 16px;background:#FFFBEF;border-radius:8px;font-family:${FONT};font-size:12px;line-height:18px;color:#333333;"><strong style="color:#000000;">&#9432;&nbsp;${title}</strong><br />${html}</td>
</tr></table>`;
}

const alignOf = (index: number, count: number, rightAlignLast: boolean) =>
  rightAlignLast && index === count - 1 ? 'right' : 'left';

export function emailTable(headers: string[], rows: string, rightAlignLast = false): string {
  const head = headers
    .map((header, i) => `<th align="${alignOf(i, headers.length, rightAlignLast)}" style="padding:8px 6px;border-bottom:1px solid #E5E5E5;font-size:12px;font-weight:600;color:${MUTED};">${header}</th>`)
    .join('');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px;border-collapse:collapse;font-family:${FONT};font-size:13px;color:#111111;"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`;
}

export function emailTableRow(cells: string[], rightAlignLast = false): string {
  return `<tr>${cells
    .map((cell, i) => `<td align="${alignOf(i, cells.length, rightAlignLast)}" style="padding:8px 6px;border-bottom:1px solid #F0F0F0;">${cell}</td>`)
    .join('')}</tr>`;
}

export function supportLink(email: string = SUPPORT_EMAIL_PLACEHOLDER): string {
  return `<a href="mailto:${email}" style="color:${LINK};">${email}</a>`;
}

export function supportParagraph(): string {
  return emailParagraph(
    `If you have any questions or need assistance during this process, our support team is here to help. Feel free to reach out to us at ${supportLink()}.`,
  );
}

/** The shared FleetPro email shell. Text may hold {{var}} placeholders for renderTemplate. */
export function emailLayout(options: EmailLayoutOptions): string {
  const support = options.support === false ? '' : (options.support ?? supportParagraph());
  const thanks = options.thanks === false ? '' : emailParagraph(options.thanks ?? 'Thank you for choosing FleetPro.');
  const signOff = options.signOff === false ? '' : emailParagraph('Best regards,<br />The FleetPro Team');
  const greeting = options.greeting ? `<p style="margin:0;font-weight:700;">${options.greeting}</p>` : '';
  const subtitle = options.subtitle
    ? `<p style="margin:8px 0 0;font-size:14px;line-height:20px;color:${MUTED};">${options.subtitle}</p>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="x-apple-disable-message-reformatting" />
<title>${options.title}</title>
</head>
<body style="margin:0;padding:0;background:#EDEDED;">${options.preheader ? preheader(options.preheader) : ''}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#EDEDED;">
<tr><td align="center" style="padding:32px 12px;">
<table role="presentation" width="584" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:584px;background:#FFFFFF;border-radius:24px;font-family:${FONT};">
<tr><td style="padding:32px 40px;background-color:#000000;background-image:${HEADER_STRIPES};border-radius:24px 24px 0 0;">${logo('header')}</td></tr>
<tr><td align="center" style="padding:32px 40px 0;font-family:${FONT};">
<h1 style="margin:0;font-size:24px;line-height:32px;font-weight:700;color:#000000;">${options.title}</h1>
${subtitle}
</td></tr>
<tr><td style="padding:24px 40px;"><div style="height:0;line-height:0;font-size:0;border-top:2px dashed ${YELLOW};">&nbsp;</div></td></tr>
<tr><td align="left" style="padding:0 40px 32px;font-family:${FONT};font-size:14px;line-height:20px;color:#111111;">
${greeting}
${options.body}
${support}
${thanks}
${signOff}
${options.note ? emailMeta(options.note) : ''}
</td></tr>
<tr><td style="padding:28px 40px;background-color:#000000;background-image:linear-gradient(#000000,#000000);border-radius:0 0 24px 24px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td valign="middle" width="50%" style="padding-right:16px;">${logo('footer')}</td>
<td valign="middle" style="padding-left:20px;border-left:1px solid #333333;font-family:${FONT};font-size:12px;line-height:18px;color:#FFFFFF;">
<p style="margin:0 0 2px;font-size:14px;font-weight:700;color:#FFFFFF;">Need Help?</p>
<p style="margin:0 0 10px;color:#BDBDBD;">Our Support team is here for you</p>
<p style="margin:0;">&#9993;&nbsp; <a href="mailto:${SUPPORT_EMAIL_PLACEHOLDER}" style="color:#FFFFFF;text-decoration:none;">${SUPPORT_EMAIL_PLACEHOLDER}</a></p>
</td>
</tr></table>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}
