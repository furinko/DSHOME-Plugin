// Shared public-text guard for operation instructions and portable definitions.
// Definitions must not embed URLs, local paths, active content or credentials.
const INVISIBLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u;
const LOCAL_PATH_OR_URL = [
  /[a-z]:[\\/]|\\\\|\/\/[^\s/]+\/|(?:^|[\s\p{P}`=])(?:~|\.{1,2})[\\/]|\bfile:/iu,
  /(?:^|[\s\p{Ps}\p{Pi}"'`=：:])[\\/][^\s/\\]+[\\/]|(?:^|[\p{Ps}\p{Pi}"'`])\s*\/(?![\d\s])[^/]+/u,
  /(?:^|[^a-z0-9_)])\/(?:home|users|root|mnt|volumes|private|etc|opt|srv|var|tmp|usr|storage|data)(?:\/|\b)/i,
  /[^\x00-\x7f](?:\/[^\s/]+){3}/u,
  /[\\/][^\s/\\]{1,256}\.(?:csv|xlsx?|jsonl?|ya?ml|env|db|txt|md|log|toml|ini)\b/i,
  /(?:^|[^\w/])\/\/[^\s/]+/u,
  /\b[a-z][a-z0-9+.-]{1,15}:\/\/[^\s]/iu,
  /\bwww\.[a-z0-9-]+(?:\.[a-z0-9-]+)+\b/iu,
];
// Instructions may not carry a bare domain either. Portable definition text
// deliberately opts out of this rule: formulas/labels can legitimately contain
// expressions such as "price.net" that are not URLs.
const BARE_DOMAIN = /\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|ai|co|cn|dev|app|info|biz|me|tv|xyz|example|test|invalid|local|internal|site|online|cloud|tech)\b(?:[/?#][^\s]*)?/iu;
const SCRIPT_OR_CREDENTIAL = [
  /(?:javascript|vbscript)\s*:|data\s*:\s*text\/html|<\s*\/?(?:script|iframe|object|embed)\b/i,
  /-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:authorization\s*:|bearer\s+\S+|(?:api[_-]?key|(?:access[_-]?)?token|password|passwd|secret|private[_-]?key|credential|cookie)\s*[:=：]\s*\S+|sk-[\w-]{12,})/i,
  /(?:api[_-]?key|access[_-]?key|secret(?:[_-]?key)?|(?:access|auth|refresh|session)?[_-]?token|password|passwd|credential|private[_-]?key|authorization|cookie|密码|密钥|令牌|凭据)\s*[:=：]\s*\S+/i,
];

export function hasInvisibleText(value) {
  return INVISIBLE.test(value);
}
export function hasLocalPathOrUrl(value, { bareDomains = false } = {}) {
  return LOCAL_PATH_OR_URL.some(rule => rule.test(value)) || (bareDomains && BARE_DOMAIN.test(value));
}
export function hasScriptOrCredential(value) {
  return SCRIPT_OR_CREDENTIAL.some(rule => rule.test(value));
}
