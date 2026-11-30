/** "a" or "an" for a name, by its first sound: "an HAProxy", "an Envoy", "an AdGuard Home", "a Pi-hole". */
export function article(name: string): 'a' | 'an' {
  const w = name.trim()
  // Names read letter by letter start with a vowel sound when the first letter does: HAProxy ("aitch"), NGINX ("en").
  if (/^[A-Z]{2,}/.test(w)) return /^[AEFHILMNORSX]/.test(w) ? 'an' : 'a'
  return /^[aeiou]/i.test(w) ? 'an' : 'a'
}
