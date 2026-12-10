const BROWSERS: Array<[string, RegExp]> = [
  ['Edge', /Edg(?:e|A|iOS)?\/[\d.]+/],
  ['Opera', /OPR\/[\d.]+/],
  ['Samsung Internet', /SamsungBrowser\/[\d.]+/],
  ['Chrome', /(?:Chrome|CriOS)\/[\d.]+/],
  ['Firefox', /(?:Firefox|FxiOS)\/[\d.]+/],
  ['Safari', /Version\/[\d.]+.*Safari\//],
];

const SYSTEMS: Array<[string, RegExp]> = [
  ['Android', /Android/],
  ['iOS', /iPhone|iPad|iPod/],
  ['Windows', /Windows/],
  ['macOS', /Mac OS X|Macintosh/],
  ['Linux', /Linux/],
];

/** "Chrome on Windows" from a User-Agent; the raw agent trimmed when neither part is known. */
export function describeUserAgent(userAgent: string): string | null {
  const agent = userAgent.trim();
  if (!agent) return null;
  const browser = BROWSERS.find(([, pattern]) => pattern.test(agent))?.[0];
  const system = SYSTEMS.find(([, pattern]) => pattern.test(agent))?.[0];
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? system ?? agent.slice(0, 80);
}
