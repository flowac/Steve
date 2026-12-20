import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_MESSAGE_LENGTH,
  normalizeMessage,
  validateMessage,
  normalizeUsername,
  validateUsername,
} from '../public/js/moderation.js';

test('normalizeMessage collapses whitespace/control chars and strips invisible/bidi chars', () => {
  assert.equal(normalizeMessage('  Justice   For\n\tSteve !  '), 'Justice For Steve !');
  assert.equal(normalizeMessage('Café\r\nNight   City'), 'Café Night City');
  assert.equal(normalizeMessage('   \n\t  '), '');
  // Bidi override and zero-width padding stripped from stored message text
  assert.equal(normalizeMessage('hey\u200B\u202E\uFEFF'), 'hey');
  // ZWJ emoji remains intact
  assert.equal(normalizeMessage('👨‍👩‍👧'), '👨‍👩‍👧');
});

test('140-char Unicode code-point parity', () => {
  const exactly140 = '🔥'.repeat(140);
  const resOk = validateMessage(exactly140);
  assert.equal(resOk.ok, true);
  assert.equal(Array.from(resOk.value).length, MAX_MESSAGE_LENGTH);

  const over140 = '🔥'.repeat(141);
  const resFail = validateMessage(over140);
  assert.equal(resFail.ok, false);
  assert.equal(resFail.code, 'TOO_LONG');

  const empty = validateMessage('   \u200B\u200C  ');
  assert.equal(empty.ok, false);
  assert.equal(empty.code, 'EMPTY');
});

test('Link blocking catches URLs, bare/spaced domains, workarounds, Unicode, IPs, ports, commas', () => {
  const blockedSamples = [
    'https://example.com',
    'http://example.com/path?x=1',
    'www.example.com',
    'example.com',
    'example . com',
    'e x a m p l e . c o m',
    'd-i-s-c-o-r-d . g-g',
    'example (dot) com',
    'example [dot] com',
    'example [ dot ] com',
    'example (d o t) com',
    'example d.o.t com',
    'example dawt com',
    'example(.)com',
    'example dot c o m',
    'example dot com',
    'hxxp://evil.org',
    'hxxps://evil.org/steal',
    'http[:]//evil.org',
    'ｅｘａｍｐｌｅ．ｃｏｍ',
    'ex\u200Bample.com',
    'еxample.com', // Cyrillic е
    'example。com', // CJK dot
    'xn--bcher-kva.example',
    'site:8080',
    'foo.bar/xyz',
    '192.168.1.1',
    '192 (dot) 168 (dot) 1 (dot) 1',
    '//2130706433',
    'example,com',
    'discord,gg',
    't,me/abc',
    'bit.ly/steve',
    'mailto:steve@nightcity.net',
  ];

  for (const sample of blockedSamples) {
    const res = validateMessage(sample);
    assert.equal(res.ok, false, `Expected link to be blocked: ${JSON.stringify(sample)}`);
    assert.equal(res.code, 'LINK_BLOCKED', `Expected LINK_BLOCKED for: ${JSON.stringify(sample)}`);
    assert.equal(res.error, "Links aren't allowed");
  }
});

test('Link filter allows normal prose and avoids false positives', () => {
  const allowedSamples = [
    'Justice For Steve !',
    "I'm sad. Me too.",
    'Wait... is he okay?',
    'He tried. It hurt.',
    '3.5/5',
    'polka dot',
    '@Steve',
    'ok,so',
    'yes,no',
    'hi,me',
    'fine,it',
    'go,us',
    'me,too',
    'He left Night City on a bus.',
    '>be me, sitting on the stairs',
  ];

  for (const sample of allowedSamples) {
    const res = validateMessage(sample);
    assert.equal(res.ok, true, `Expected message to pass: ${JSON.stringify(sample)} (got ${res.code}: ${res.error})`);
  }
});

test('Profanity filter blocks direct, leetspeak, repeated, spaced profanity and slurs', () => {
  const blockedProfanity = [
    'what the fuck',
    'f u c k this',
    'fuuuuck',
    'sh1t happens',
    'b!tch',
    'a$$hole',
    'f4ggot',
    'n1gger',
  ];

  for (const sample of blockedProfanity) {
    const res = validateMessage(sample);
    assert.equal(res.ok, false, `Expected profanity to be blocked: ${JSON.stringify(sample)}`);
    assert.equal(res.code, 'PROFANITY_BLOCKED', `Expected PROFANITY_BLOCKED for: ${JSON.stringify(sample)}`);
  }
});

test('Profanity filter avoids Scunthorpe and spaced-letter false positives', () => {
  const allowedSamples = [
    'i m so sad',
    'u r a legend',
    'plan b',
    'classic',
    'pass',
    'assassin',
    'scrap',
    'Night City is harsh',
  ];

  for (const sample of allowedSamples) {
    const res = validateMessage(sample);
    assert.equal(res.ok, true, `Expected message to pass: ${JSON.stringify(sample)} (got ${res.code}: ${res.error})`);
  }
});

test('Username normalization and validation enforces charset, length, link, and profanity rules', () => {
  assert.equal(normalizeUsername('  Steve_Fan-77 \u200B '), 'Steve_Fan-77');
  assert.equal(validateUsername('V_77').ok, true);
  assert.equal(validateUsername('Night Runner').ok, true);

  assert.equal(validateUsername('a').ok, false);
  assert.equal(validateUsername('a'.repeat(25)).ok, false);
  assert.equal(validateUsername('bad@name!').ok, false);
  assert.equal(validateUsername('example.com').ok, false);
  assert.equal(validateUsername('example.com').code, 'LINK_BLOCKED');
  assert.equal(validateUsername('fuck_you').ok, false);
  assert.equal(validateUsername('fuck_you').code, 'PROFANITY_BLOCKED');
});
