import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SKINS, listSkins } from '../src/skins.mjs';
import { QUESTIONS, generateWorkbookPdf, validateAnswers } from '../src/workbook.mjs';
import { sanitiseWinAnsi, textWidth, wrapText } from '../src/pdf.mjs';

const base = {
  skin: 'study-sprint',
  name: 'Maya Tan',
  goal: 'My end-of-term marketing exam',
  why: 'I want the grades to show what I can actually do.',
  startDate: '2027-01-04',
  weeks: 8,
  days: ['Mon', 'Wed', 'Sat'],
  minutes: 30,
  obstacle: 'Evenings disappear into my phone',
  adult: true,
};

const pageCount = (pdf) => (pdf.toString('latin1').match(/\/Type \/Page[^s]/g) ?? []).length;
const is422 = (field) => (error) => error.status === 422 && error.field === field;

// --- Skins -----------------------------------------------------------------

test('there are six complete skins', () => {
  assert.equal(Object.keys(SKINS).length, 6);
  for (const skin of Object.values(SKINS)) {
    assert.equal(SKINS[skin.slug], skin);
    for (const key of ['title', 'tagline', 'buyer', 'goalLabel', 'goalExample']) {
      assert.ok(typeof skin[key] === 'string' && skin[key].length > 0, `${skin.slug}.${key}`);
    }
    assert.equal(skin.accent.length, 3);
    assert.ok(skin.accent.every((v) => v >= 0 && v <= 1), `${skin.slug} accent in 0-1`);
    assert.equal(skin.themes.length, 12, `${skin.slug} has 12 themes`);
    assert.ok(skin.prompts.length >= 12, `${skin.slug} has at least 12 prompts`);
    assert.ok(skin.sessionVerbs.length >= 7, `${skin.slug} covers a 7-day week`);
  }
});

test('listSkins exposes shopfront metadata, never the paid content', () => {
  const skins = listSkins();
  assert.equal(skins.length, 6);
  for (const skin of skins) {
    assert.ok(skin.slug && skin.title && skin.tagline && skin.buyer && skin.goalLabel);
    assert.equal(skin.themes, undefined);
    assert.equal(skin.prompts, undefined);
    assert.equal(skin.sessions, undefined);
  }
});

test('QUESTIONS covers every answer field', () => {
  const keys = QUESTIONS.map((q) => q.key);
  for (const key of ['skin', 'name', 'goal', 'why', 'startDate', 'weeks', 'days', 'minutes', 'obstacle', 'adult']) {
    assert.ok(keys.includes(key), key);
  }
});

// --- Validation gates --------------------------------------------------------

test('valid answers normalise', () => {
  const answers = validateAnswers({
    ...base, name: '  Maya   Tan ', weeks: '8', minutes: '30', days: ['sat', 'Mon', 'Wed', 'Mon'],
  });
  assert.equal(answers.name, 'Maya Tan');
  assert.equal(answers.weeks, 8);
  assert.equal(answers.minutes, 30);
  assert.deepEqual(answers.days, ['Mon', 'Wed', 'Sat']);
  assert.equal(answers.adult, true);
});

test('adults only: adult must be exactly true', () => {
  for (const adult of [false, undefined, 'true', 1, null]) {
    assert.throws(() => validateAnswers({ ...base, adult }), is422('adult'));
  }
});

test('unknown skin is a 422', () => {
  assert.throws(() => validateAnswers({ ...base, skin: 'therapy' }), is422('skin'));
  assert.throws(() => validateAnswers({ ...base, skin: 42 }), is422('skin'));
});

test('string fields are required and capped', () => {
  for (const field of ['name', 'goal', 'why', 'obstacle']) {
    assert.throws(() => validateAnswers({ ...base, [field]: '   ' }), is422(field), field);
    assert.throws(() => validateAnswers({ ...base, [field]: undefined }), is422(field), field);
    assert.throws(() => validateAnswers({ ...base, [field]: 'x'.repeat(500) }), is422(field), field);
  }
});

test('start date must be real and in YYYY-MM-DD form', () => {
  for (const startDate of ['2027-02-30', '2027-13-01', '04/01/2027', 'soon', '1999-01-01', 20270104]) {
    assert.throws(() => validateAnswers({ ...base, startDate }), is422('startDate'), String(startDate));
  }
  assert.equal(validateAnswers({ ...base, startDate: '2028-02-29' }).startDate, '2028-02-29');
});

test('weeks, minutes and days are closed choices', () => {
  assert.throws(() => validateAnswers({ ...base, weeks: 6 }), is422('weeks'));
  assert.throws(() => validateAnswers({ ...base, minutes: 20 }), is422('minutes'));
  assert.throws(() => validateAnswers({ ...base, days: [] }), is422('days'));
  assert.throws(() => validateAnswers({ ...base, days: ['Mon', 'Funday'] }), is422('days'));
  assert.throws(() => validateAnswers({ ...base, days: 'Mon' }), is422('days'));
  assert.equal(validateAnswers({ ...base, days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] }).days.length, 7);
});

test('strings are sanitised for WinAnsi', () => {
  const answers = validateAnswers({
    ...base,
    name: 'Sofía \u{1F4F7} Ramírez',
    goal: 'Don\u2019t panic \u2014 just \u201Crevise\u201D\u2026',
  });
  assert.equal(answers.name, 'Sofía Ramírez');
  assert.ok(!/[^\x00-\xff]/.test(answers.goal), 'every character fits one WinAnsi byte');
  assert.equal(sanitiseWinAnsi(sanitiseWinAnsi(answers.goal)), answers.goal, 'sanitising is idempotent');
  assert.throws(() => validateAnswers({ ...base, name: '\u{1F4F7}\u{1F4F7}' }), is422('name'));
});

test('non-object answers are a 422', () => {
  for (const input of [null, undefined, 'hello', []]) {
    assert.throws(() => validateAnswers(input), (e) => e.status === 422);
  }
});

// --- Text measurement --------------------------------------------------------

test('wrapping never overflows, even on one enormous word', () => {
  const style = { font: 'bold', size: 12 };
  const lines = wrapText(`Short words and then ${'extraordinarily'.repeat(8)} and a tail`, 180, style);
  assert.ok(lines.length > 3);
  for (const line of lines) assert.ok(textWidth(line, style) <= 180, line);
});

// --- The PDF itself ----------------------------------------------------------

test('a real PDF: header, trailer, A4, page numbers', () => {
  const pdf = generateWorkbookPdf(base);
  assert.ok(Buffer.isBuffer(pdf));
  assert.equal(pdf.subarray(0, 8).toString('latin1'), '%PDF-1.4');
  assert.ok(pdf.toString('latin1').trimEnd().endsWith('%%EOF'));
  assert.ok(pdf.toString('latin1').includes('/MediaBox [0 0 595.28 841.89]'));
  assert.ok(pdf.toString('latin1').includes('(1 / 20)'));
  assert.ok(pdf.toString('latin1').includes('(20 / 20)'));
});

test('full page counts for 4, 8 and 12 weeks', () => {
  // cover + how to use + tracker + 2 per week + final review
  assert.equal(pageCount(generateWorkbookPdf({ ...base, weeks: 4 })), 12);
  assert.equal(pageCount(generateWorkbookPdf({ ...base, weeks: 8 })), 20);
  assert.equal(pageCount(generateWorkbookPdf({ ...base, weeks: 12 })), 28);
});

test('deterministic: same answers, same bytes', () => {
  assert.ok(generateWorkbookPdf(base).equals(generateWorkbookPdf({ ...base })));
  assert.ok(generateWorkbookPdf(base, { preview: true })
    .equals(generateWorkbookPdf(validateAnswers(base), { preview: true })));
  assert.ok(!generateWorkbookPdf(base).equals(generateWorkbookPdf({ ...base, name: 'Other Person' })));
});

test('preview is 3 marked pages and leaks no later week', () => {
  for (const skin of Object.values(SKINS)) {
    const pdf = generateWorkbookPdf({ ...base, skin: skin.slug, weeks: 12 }, { preview: true });
    const text = pdf.toString('latin1');
    assert.equal(pageCount(pdf), 3, skin.slug);
    assert.ok(/preview/i.test(text), `${skin.slug} is marked as a preview`);
    assert.ok(text.includes(sanitiseWinAnsi(skin.themes[0])), `${skin.slug} shows week 1`);
    for (const theme of skin.themes.slice(1)) {
      assert.ok(!text.includes(sanitiseWinAnsi(theme)), `${skin.slug} leaked "${theme}"`);
    }
    for (const prompt of skin.prompts) {
      assert.ok(!text.includes(sanitiseWinAnsi(prompt)), `${skin.slug} leaked a journal prompt`);
    }
  }
});

test('every skin generates a full book', () => {
  for (const skin of Object.values(SKINS)) {
    const pdf = generateWorkbookPdf({ ...base, skin: skin.slug, weeks: 12 });
    assert.equal(pageCount(pdf), 28, skin.slug);
    assert.ok(pdf.toString('latin1').includes(sanitiseWinAnsi(skin.themes[11])), skin.slug);
  }
});

test('sessions land on the chosen days, whatever day the book starts', () => {
  // Starts Wednesday 6 Jan 2027; the only chosen day is Monday, so week 1
  // must contain Monday 11 Jan, inside its seven-day run.
  const pdf = generateWorkbookPdf(
    { ...base, startDate: '2027-01-06', days: ['Mon'], weeks: 4 }, { preview: true });
  assert.ok(pdf.toString('latin1').includes('(11 Jan)'));
});

test('the extremes still generate: 7 days, longest allowed answers', () => {
  const pdf = generateWorkbookPdf({
    ...base,
    skin: 'many-projects',
    name: 'A'.repeat(50),
    goal: 'word '.repeat(27).trim(),
    why: 'because '.repeat(24).trim(),
    obstacle: 'meetings '.repeat(15).trim(),
    weeks: 12,
    days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
    minutes: 15,
  });
  assert.equal(pageCount(pdf), 28);
});
