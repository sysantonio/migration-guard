import { createHash } from 'node:crypto';

const day = 86400000;
const levels = new Set(['error', 'warning']);
const hash = text => createHash('sha256').update(text).digest('hex');
export const identify = statement => hash(statement);

function shape(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(k => !keys.includes(k))) throw Error('Invalid ' + label + ' or unknown key');
}

// JSON.parse accepts duplicate keys. Reject ambiguous policies, including escaped keys.
export function uniqueKeys(text) {
  const stack = [];
  let token;
  for (const [part] of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}:]/g)) {
    if (part === '{') stack.push(new Set());
    else if (part === '}') stack.pop();
    else if (part === ':') {
      const key = JSON.parse(token);
      if (stack.at(-1).has(key)) throw Error('Duplicate JSON key');
      stack.at(-1).add(key);
    } else token = part;
  }
}

function plain(s, max) {
  return typeof s === 'string' && s.length > 0 && s.length <= max &&
    s.trim() === s && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s);
}

export function parsePolicy(text, ruleIds, today = new Date().toISOString().slice(0, 10)) {
  let document;
  try { document = JSON.parse(text); } catch { throw Error('Invalid JSON policy'); }
  uniqueKeys(text);
  shape(document, ['version', 'rules', 'exceptions'], 'policy');
  if (document.version !== 1) throw Error('Policy version must be 1');
  const { rules = {}, exceptions = [] } = document;
  shape(rules, [...ruleIds], 'rule configuration');
  if (Object.values(rules).some(value => !levels.has(value))) throw Error('Use error or warning for each rule');
  if (!Array.isArray(exceptions)) throw Error('Expected an array of exceptions');

  const seen = new Set();
  for (const entry of exceptions) {
    shape(entry, ['fingerprint', 'owner', 'reason', 'expires'], 'exception');
    const { fingerprint, owner, reason, expires } = entry;
    if (typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint) || seen.has(fingerprint)) {
      throw Error('Expected a unique lowercase SHA-256 fingerprint');
    }
    seen.add(fingerprint);
    if (!plain(owner, 128) || !plain(reason, 500)) throw Error('Provide a single-line owner and reason');
    const date = typeof expires === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(expires) ? Date.parse(expires) : NaN;
    if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== expires ||
        date > Date.parse(today) + 90 * day) {
      throw Error('Expected a real YYYY-MM-DD expiry at most 90 days ahead');
    }
  }
  return { rules, exceptions, today };
}

// A duplicate statement needs a separate exception, even on the same physical line.
export function fingerprintFindings(found, file, dialect, wrapped) {
  const counts = new Map();
  return found.map(({ anchor, ...finding }) => {
    if (typeof anchor !== 'string' || !/^[a-f0-9]{64}$/.test(anchor)) throw Error('Missing statement identity');
    const key = finding.rule + ':' + anchor;
    const occurrence = (counts.get(key) || 0) + 1;
    counts.set(key, occurrence);
    const fingerprint = hash(JSON.stringify([1, dialect, wrapped, file, finding.rule, anchor, occurrence]));
    return { file, ...finding, fingerprint };
  });
}

export function evaluate(findings, failOn, policy, partial) {
  const active = new Map();
  const policyIssues = [];
  for (const entry of policy.exceptions) {
    if (entry.expires <= policy.today) policyIssues.push({ type: 'expired', ...entry });
    else active.set(entry.fingerprint, entry);
  }

  const reviewed = findings.map(f => {
    const level = policy.rules[f.rule] ?? f.level;
    const exception = active.get(f.fingerprint);
    active.delete(f.fingerprint);
    const blocking = !exception && (level === 'error' || failOn === 'warning');
    return { ...f, defaultLevel: f.level, level, blocking, ...(exception ? { exception } : {}) };
  });
  if (!partial) {
    for (const entry of active.values()) policyIssues.push({ type: 'stale', ...entry });
  }

  const blocking = reviewed.filter(f => f.blocking).length;
  const waived = reviewed.filter(f => f.exception).length;
  return {
    failed: blocking > 0 || policyIssues.length > 0,
    findings: reviewed, blocking, waived, policyIssues,
    unverified: partial ? active.size : 0,
  };
}
