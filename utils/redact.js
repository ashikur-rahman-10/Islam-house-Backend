const SENSITIVE_KEY = /password|token|secret|authorization|serviceaccount|privatekey|cardnumber/i;

// Never store passwords, Firebase tokens, payment secrets in audit logs
export function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object' && !(value instanceof Date) && !value._bsontype) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, SENSITIVE_KEY.test(k) ? '[REDACTED]' : redact(v)]),
    );
  }
  return value;
}
