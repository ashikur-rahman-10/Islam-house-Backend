import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSearchText, normalizeSearch, searchTokens, tokenRegexes } from '../utils/search.js';

const matches = (stored, query) => tokenRegexes(query).every((rx) => rx.test(stored));

test('English: case, accents, punctuation and spacing do not matter', () => {
  assert.equal(normalizeSearch('  Riyāḍus-Salihīn!! '), 'riyadus salihin');
  assert.deepEqual(searchTokens('RIYADUS   Salihin'), ['riyadus', 'salihin']);
});

test('Bangla: the two ways of typing য় / ড় / ঢ় are the same', () => {
  assert.equal(normalizeSearch('ব\u09DFস'), normalizeSearch('ব\u09AF\u09BCস'));
  assert.equal(normalizeSearch('পা\u09DC'), normalizeSearch('পা\u09A1\u09BC'));
  assert.equal(normalizeSearch('ক\u09CBট'), normalizeSearch('ক\u09C7\u09BEট')); // ো typed as ে + া
  assert.equal(normalizeSearch('র\u200dয'), normalizeSearch('রয'));              // joiners are ignored
  assert.ok(normalizeSearch('রিয়াদুস সালিহীন').includes('সালিহীন')); // vowel signs are kept
});

test('a book with a Bangla title is found by Bangla OR English words once it has an English title / spellings', () => {
  const stored = buildSearchText({ title: 'রিয়াদুস সালিহীন', titleAlt: 'Riyadus Salihin', keywords: 'Riyad us Saliheen, riyadussalihin' });
  for (const q of ['রিয়াদুস', 'সালিহীন রিয়াদুস', 'riyadus', 'SALIHIN riyadus', 'saliheen', 'Riyād', 'riyad us']) {
    assert.equal(matches(stored, q), true, `should find: ${q}`);
  }
  assert.equal(matches(stored, 'hadith'), false);
  assert.equal(matches(stored, 'riyadus fiqh'), false); // every word must match
});

test('partial words match, empty search yields no filter', () => {
  const stored = buildSearchText({ title: 'Seerah of the Prophet', titleAlt: 'নবীজির জীবনী' });
  assert.equal(matches(stored, 'seer'), true);
  assert.equal(matches(stored, 'নবী'), true);
  assert.deepEqual(searchTokens('   '), []);
  assert.deepEqual(searchTokens('?!'), []);
});

// ---------------- Banglish (Bangla typed in English letters) ----------------
import { buildSearchKey, phoneticClauseKey, phoneticKey } from '../utils/search.js';

const banglishFinds = (storedKey, query) => searchTokens(query).every((t) => { const k = phoneticClauseKey(t); return k ? new RegExp(k).test(storedKey) : false; });

test('Bangla words and their English spellings reduce to the same sound key', () => {
  const same = (...words) => assert.equal(new Set(words.map(phoneticKey)).size, 1, `should be equal: ${words.join(' | ')}`);
  same('সালিহীন', 'Salihin', 'Saliheen', 'Saleheen');
  same('রিয়াদুস', 'riyadus', 'Riyadus');
  same('ফজর', 'Fajr', 'fojor');
  same('মুহাম্মদ', 'Muhammad', 'Mohammad', 'Mohammed');
  same('কুরআন', 'Quran', "Qur'an", 'Koran');
  same('শরীয়ত', 'Shariyat', 'sharia\u0074');
  assert.notEqual(phoneticKey('সালিহীন'), phoneticKey('hadith'));
});

test('a Bangla-only book is found by typing its name in Banglish (and in Bangla)', () => {
  const key = buildSearchKey({ title: 'রিয়াদুস সালিহীন' });
  for (const q of ['riyadus salihin', 'Riyadus Saliheen', 'salihin riyadus', 'saliheen', 'সালিহীন']) {
    assert.equal(banglishFinds(key, q), true, `should find: ${q}`);
  }
  assert.equal(banglishFinds(key, 'fajr'), false);
  assert.equal(banglishFinds(key, 'riyadus fajr'), false);   // every word must match
});

test('very short words are not matched by sound (too many false results)', () => {
  assert.equal(phoneticClauseKey('sal'), null);
  assert.equal(phoneticClauseKey('a'), null);
  assert.ok(phoneticClauseKey('salihin'));
});
