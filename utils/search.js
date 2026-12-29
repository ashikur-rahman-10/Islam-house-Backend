// Search that works for Bangla and English, in any spelling form of the same letters.
// The same function is applied to what is SAVED (searchText) and to what the user TYPES, so they always line up.

/** lower-case, remove Latin accents, unify Bangla letter forms (য় = য+়), drop ZWJ/ZWNJ, punctuation -> space */
export function normalizeSearch(text) {
  return String(text ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')       // Latin accents only (Bangla vowel signs are U+09xx and are kept)
    .normalize('NFC')
    .replace(/[\u200c\u200d]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
    .trim();
}

/** words of the query; a book must match ALL of them (in any order) */
export const searchTokens = (q) => normalizeSearch(q).split(' ').filter(Boolean).slice(0, 6);

/** one case-insensitive regex per word (the same ones the database query uses) */
export const tokenRegexes = (q) => searchTokens(q).map((t) => new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));

/** what we store on a book so it can be found by either language's title or by extra spellings */
export const buildSearchText = ({ title, titleAlt, keywords }) => normalizeSearch([title, titleAlt, keywords].filter(Boolean).join(' '));
export const buildSearchName = ({ name, nameAlt }) => normalizeSearch([name, nameAlt].filter(Boolean).join(' '));

// ---------------------------------------------------------------------------------------------
// Banglish search: Bangla typed in English letters ("riyadus salihin" for রিয়াদুস সালিহীন).
// Spellings vary too much to match letter by letter, so both sides are reduced to a "consonant skeleton":
// Bangla letters are mapped to the English consonant they sound like, similar sounds are merged
// (sh/s, ch/k, f/ph/p, v/b, z/j ...), and vowels, h, y and w are dropped. Salihin, Saleheen and সালিহীন all become "sln".
// It is deliberately approximate: it finds books spelt differently, and may occasionally show an extra one.
// ---------------------------------------------------------------------------------------------
const BN = {
  'ক': 'k',
  'খ': 'k',
  'গ': 'g',
  'ঘ': 'g',
  'ঙ': 'ng',
  'চ': 'k',
  'ছ': 'k',
  'জ': 'j',
  'ঝ': 'j',
  'ঞ': 'n',
  'ট': 't',
  'ঠ': 't',
  'ড': 'd',
  'ঢ': 'd',
  'ণ': 'n',
  'ত': 't',
  'থ': 't',
  'দ': 'd',
  'ধ': 'd',
  'ন': 'n',
  'প': 'p',
  'ফ': 'p',
  'ব': 'b',
  'ভ': 'b',
  'ম': 'm',
  'য': 'j',
  'র': 'r',
  'ল': 'l',
  'শ': 's',
  'ষ': 's',
  'স': 's',
  'ৎ': 't',
  'ং': 'ng',
  'ড়': 'r',
  'ঢ়': 'r',
  'য়': '',
};
const BN_DIGITS = '০১২৩৪৫৬৭৮৯';

const tokenKey = (w) => w
  .replace(/chh|ch/g, 'k')
  .replace(/sh/g, 's')
  .replace(/([kgtdbpj])h/g, '$1')
  .replace(/h/g, '')
  .replace(/[cq]/g, 'k')
  .replace(/x/g, 'ks')
  .replace(/z/g, 'j')
  .replace(/f/g, 'p')
  .replace(/v/g, 'b')
  .replace(/[aeiouyw]/g, '')
  .replace(/(.)\1+/g, '$1');

export function phoneticKey(text) {
  const chars = [...String(text ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').toLowerCase()];
  let out = '';
  for (let i = 0; i < chars.length; i += 1) {
    const c = chars[i];
    if (chars[i + 1] === '\u09BC' && (c === 'ড' || c === 'ঢ' || c === 'য')) { out += c === 'য' ? '' : 'r'; i += 1; continue; } // ড় ঢ় য়
    if (c in BN) out += BN[c];
    else if (c >= '\u0980' && c <= '\u09FF') { const d = BN_DIGITS.indexOf(c); out += d >= 0 ? String(d) : ''; } // vowels / signs dropped, digits kept
    else out += c;
  }
  return out.replace(/[\u200c\u200d']/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').filter(Boolean).map(tokenKey).filter(Boolean).join(' ');
}

// Address search: every typed word must be in the address, in any order. Bangla and English digits match each other,
// and so do the two ways of typing য় ড় ঢ়.
const BN_NUM = '০১২৩৪৫৬৭৮৯';
export const addressRegexes = (term) => String(term ?? '').normalize('NFC').split(/[\s,;।]+/).filter(Boolean).slice(0, 8).map((word) => new RegExp(
  word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/[0-9০-৯]/g, (d) => { const n = d <= '9' ? Number(d) : BN_NUM.indexOf(d); return `[${n}${BN_NUM[n]}]`; })
    .replace(/([যডঢ])\u09BC/g, (m, c) => `(?:${m}|${{ 'য': '\u09DF', 'ড': '\u09DC', 'ঢ': '\u09DD' }[c]})`),
  'i',
));

export const MIN_KEY_LENGTH = 3; // shorter skeletons ("sl", "k") would match far too many books
/** the skeleton to search for a typed word, or null when the word is too short for sound-alike matching */
export const phoneticClauseKey = (token) => { const k = phoneticKey(token); return k.length >= MIN_KEY_LENGTH ? k : null; };

export const buildSearchKey = ({ title, titleAlt, keywords }) => phoneticKey([title, titleAlt, keywords].filter(Boolean).join(' '));
export const buildNameKey = ({ name, nameAlt }) => phoneticKey([name, nameAlt].filter(Boolean).join(' '));
