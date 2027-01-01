import { splitMessageText } from '../composer/references.ts';

// The main process owns credentials. As a second precaution, omit common
// pasted credentials in otherwise public prose, including partial streams.
export function publicGuideText(text: string): string {
  return text
    .replace(/-----BEGIN [\w ]*PRIVATE KEY-----[\s\S]*?(?:-----END [\w ]*PRIVATE KEY-----|$)/gi, '…')
    .replace(/\b(?:bearer|basic)\s+[^\s,;"']+/gi, '…')
    .replace(/(?:\b[\w-]{0,64}(?:api[-_]?key|token|secret|password|passwd|authorization|cookie)|密码|密钥|令牌)["']?\s*[:=：]\s*(?:"[^"\n]*(?:"|$)|'[^'\n]*(?:'|$)|[^\s,;&]+)/gim, '…')
    .replace(/\b(?:sk-[\w-]{8,}|gh[pousr]_\w{8,}|github_pat_\w+|xox[baprs]-[\w-]+)/g, '…')
    .replace(/(:\/\/)[^\s/:@]+:[^\s/@]+@/g, '$1…@');
}

// Mirror the chips instead of indexing expanded skill bodies and their paths.
export function guideQuestion(text: string) {
  const visible = splitMessageText(text).map(part => {
    if (part.kind === 'text') return part.text;
    const ref = part.reference;
    return ref.kind === 'skill' && !ref.capabilityId ? '/skill:' + ref.label : ref.token[0] + ref.label;
  }).join('').trim();
  return publicGuideText(visible);
}
