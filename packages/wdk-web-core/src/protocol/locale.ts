export type Locale = 'en' | 'es' | 'pt'

export const LOCALES: readonly Locale[] = ['en', 'es', 'pt']

export const DEFAULT_LOCALE: Locale = 'en'

// `language` picks the catalog; `tag` is the canonical BCP 47 base tag
// (language, script, region) that formats numbers and plurals.
export type ResolvedLocale = { language: Locale; tag: string }

export const DEFAULT_RESOLVED_LOCALE: ResolvedLocale = {
  language: 'en',
  tag: 'en-US',
}

// RFC 5646 section 4.4.1 allows tags to be at least 35 characters long.
const MAX_TAG_LENGTH = 35

export function matchLocale(value: unknown): ResolvedLocale | null {
  if (typeof value !== 'string') return null
  if (value === '' || value.length > MAX_TAG_LENGTH) return null
  try {
    const [tag] = Intl.getCanonicalLocales(value)
    if (tag === undefined) return null
    // Only language, script and region reach the formatter. Variants and
    // -u-, -t-, -x- extensions are dropped, so a host cannot change digits,
    // separators or calendars through the tag. (The baseName of a tag with a
    // legacy variant such as posix still carries a -u- extension.)
    const { language, script, region } = new Intl.Locale(tag)
    const supported = LOCALES.find((locale) => locale === language)
    if (supported === undefined) return null
    return {
      language: supported,
      tag: [language, script, region].filter(Boolean).join('-'),
    }
  } catch {
    return null
  }
}

export function parseLocale(value: unknown): ResolvedLocale {
  return matchLocale(value) ?? DEFAULT_RESOLVED_LOCALE
}
