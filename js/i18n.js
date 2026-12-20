// Minimal i18n: loads UI strings and case strings as JSON, resolves dotted keys.

const FALLBACK_LANG = 'sl';
const SUPPORTED = ['sl'];

export function detectLang() {
  const saved = localStorage.getItem('lang');
  if (saved && SUPPORTED.includes(saved)) return saved;
  const nav = (navigator.language || '').slice(0, 2).toLowerCase();
  return SUPPORTED.includes(nav) ? nav : FALLBACK_LANG;
}

async function loadJson(url) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`Failed to load ${url}: ${res.status}`);
  return res.json();
}

/** Load a locale file, falling back to the default language. */
export async function loadLocale(baseUrl, lang) {
  try {
    return await loadJson(`${baseUrl}/${lang}.json`);
  } catch (err) {
    if (lang === FALLBACK_LANG) throw err;
    return loadJson(`${baseUrl}/${FALLBACK_LANG}.json`);
  }
}

function lookup(dict, key) {
  return key.split('.').reduce((node, part) => (node == null ? undefined : node[part]), dict);
}

/** Build a translate function over a dictionary: t('a.b', { n: 1 }). */
export function makeTranslator(dict) {
  const tr = (key, vars = {}) => {
    const value = lookup(dict, key);
    if (value === undefined) {
      console.warn(`Missing translation: ${key}`);
      return key;
    }
    if (typeof value !== 'string') return value;
    return value.replace(/\{(\w+)\}/g, (m, name) => (name in vars ? String(vars[name]) : m));
  };
  tr.has = (key) => lookup(dict, key) !== undefined;
  return tr;
}
