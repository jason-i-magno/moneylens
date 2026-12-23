// Removes ID and account numbers from text before it's stored or sent anywhere: Social Security numbers, runs of 7 or
// more digits, and card and account numbers in groups. Dates, dollar amounts and the last four digits after a mask (••1234) are
// kept. No imports, so the local server can use it too.
const PATTERNS = [
  /(?<!\d)\d{3}[- ]\d{2}[- ]\d{4}(?!\d)/g, // 123-45-6789, 123 45 6789
  /(?<!\d)\d{4}[ -]\d{4}[ -]\d{4}(?:[ -]\d{1,4})?(?!\d)/g, // 1234 5678 9012 3456
  /(?<!\d)\d{4}[ -]\d{6}[ -]\d{5}(?!\d)/g, // 1234 567890 12345 (15-digit cards)
  /(?<!\d)\d-\d{3}-\d{4}-\d{4}(?!\d)/g, // 1-234-5678-9012 (a bank account)
  /(?<!\d|\$|\d\.)\d{7,}(?!\d|\.\d)/g, // 1234567890123, but not $1234567 or 1234567.89
];

export function redactNumbers(text) {
  if (typeof text !== 'string') return text;
  return PATTERNS.reduce((s, re) => s.replace(re, '[number removed]'), text);
}

// redactNumbers on every string in a value (objects and arrays included)
export function redactDeep(value) {
  if (typeof value === 'string') return redactNumbers(value);
  if (Array.isArray(value)) return value.map(redactDeep);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactDeep(v)]));
  return value;
}
