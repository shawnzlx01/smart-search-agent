const CHINESE_TITLE_MAX_CHARS = 64
const DEFAULT_TITLE_MAX_CHARS = 100
const CHINESE_CHARACTER_PATTERN = /\p{Script=Han}/u

export function sanitizeFileSegment(value, fallback = 'untitled') {
  const normalized = String(value ?? '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[. ]+|[. ]+$/g, '')

  return normalized || fallback
}

export function sanitizeTitleFileSegment(value, fallback = 'untitled') {
  const normalized = sanitizeFileSegment(value, fallback)
  const maxChars = CHINESE_CHARACTER_PATTERN.test(normalized)
    ? CHINESE_TITLE_MAX_CHARS
    : DEFAULT_TITLE_MAX_CHARS
  const chars = Array.from(normalized)

  if (chars.length <= maxChars) {
    return normalized
  }

  return chars.slice(0, maxChars).join('')
}
