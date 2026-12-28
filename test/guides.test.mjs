import assert from 'node:assert/strict';
import { test } from 'node:test';

import { GUIDES, listGuides, validateGuideDefinition } from '../src/guides/index.mjs';
import marketingAgency from '../src/guides/marketing-agency.mjs';
import {
  GUIDE_QUESTIONS, substitutePlaceholders, tailorGuide, validateEmail, validateGuideAnswers,
} from '../src/guide.mjs';
import { generateGuidePdf } from '../src/guidePdf.mjs';
import { sanitiseWinAnsi } from '../src/pdf.mjs';
import { generateWorkbookPdf } from '../src/workbook.mjs';
import { SKINS } from '../src/skins.mjs';

const base = {
  guide: 'marketing-agency',
  name: 'Amira Chen',
  email: 'Amira.Chen@Example.Test',
  niche: 'independent bakeries',
  market: 'Leeds',
  channel: 'instagram',
  hours: 10,
  startDate: '2027-01-11',
  adult: true,
};

const pageCount = (pdf) => (pdf.toString('latin1').match(/\/Type \/Page[^s]/g) ?? []).length;
const is422 = (field) => (error) => error.status === 422 && error.field === field;

test('marketing-agency is guide #1 with 100 staged tasks', () => {
  const guide = GUIDES['marketing-agency'];
  assert.equal(guide, marketingAgency);
  assert.equal(guide.title, 'Start Your Own Marketing Agency');
  assert.equal(guide.tasks.length, 100);
  assert.deepEqual(guide.tasks.map((t) => t.n), Array.from({ length: 100 }, (_, i) => i + 1));
  assert.equal(guide.tasks.filter((t) => t.n <= 40).length, 40);
  assert.equal(guide.tasks.filter((t) => t.n >= 41 && t.n <= 75).length, 35);
  assert.equal(guide.tasks.filter((t) => t.n >= 76).length, 25);
  assert.match(guide.disclaimer, /no promise of clients, income, or results/i);
  validateGuideDefinition(guide);
});

test('listGuides exposes shopfront metadata, never the 100 tasks', () => {
  const guides = listGuides();
  assert.equal(guides.length, 1);
  assert.equal(guides[0].slug, 'marketing-agency');
  assert.equal(guides[0].kind, 'lazy-guide');
  assert.equal(guides[0].tasks, undefined);
  assert.ok(guides[0].channels.length >= 2);
  assert.ok(guides[0].disclaimer);
});

test('GUIDE_QUESTIONS covers the required buyer fields', () => {
  const keys = GUIDE_QUESTIONS.map((q) => q.key);
  for (const key of ['guide', 'name', 'email', 'niche', 'market', 'channel', 'hours', 'startDate', 'adult']) {
    assert.ok(keys.includes(key), key);
  }
});

test('valid guide answers normalise, including email', () => {
  const answers = validateGuideAnswers({
    ...base, name: '  Amira   Chen ', hours: '10', email: '  Amira.Chen@Example.Test ',
  });
  assert.equal(answers.name, 'Amira Chen');
  assert.equal(answers.email, 'amira.chen@example.test');
  assert.equal(answers.hours, 10);
  assert.equal(answers.product, 'lazy-guide');
});

test('email validation rejects bad addresses', () => {
  for (const email of ['', 'nope', 'a@b', 'a@b.', '@x.com', 'a @b.com', 'a@b..com']) {
    assert.throws(() => validateEmail(email), is422('email'), email);
  }
  assert.equal(validateEmail('ok.person@shop.example'), 'ok.person@shop.example');
});

test('guide validation gates adult, slug, channel, hours and date', () => {
  assert.throws(() => validateGuideAnswers({ ...base, adult: false }), is422('adult'));
  assert.throws(() => validateGuideAnswers({ ...base, guide: 'nope' }), is422('guide'));
  assert.throws(() => validateGuideAnswers({ ...base, channel: 'fax' }), is422('channel'));
  assert.throws(() => validateGuideAnswers({ ...base, hours: 7 }), is422('hours'));
  assert.throws(() => validateGuideAnswers({ ...base, startDate: '2027-02-30' }), is422('startDate'));
  assert.throws(() => validateGuideAnswers({ ...base, niche: '   ' }), is422('niche'));
});

test('unknown placeholders are rejected', () => {
  assert.throws(
    () => substitutePlaceholders('Hello {{income}}', { niche: 'x', market: 'y', channel: 'z', hours: '5' }),
    (e) => e.status === 422 && /unknown placeholder/i.test(e.message),
  );
  const broken = structuredClone(marketingAgency);
  broken.tasks[0] = { ...broken.tasks[0], body: 'Promise {{salary}} this month.' };
  assert.throws(() => validateGuideDefinition(broken), /unknown placeholder \{\{salary\}\}/);
});

test('tailoring substitutes placeholders and applies channel/hours extras', () => {
  const instagram = tailorGuide(base);
  const linkedin = tailorGuide({ ...base, channel: 'linkedin', hours: 5 });
  const setupIg = instagram.tasks[29];
  const setupLi = linkedin.tasks[29];
  assert.match(setupIg.body, /Instagram/);
  assert.ok(setupIg.extras.some((line) => /Instagram/.test(line)));
  assert.ok(setupLi.extras.some((line) => /LinkedIn/.test(line)));
  assert.ok(!setupIg.extras.some((line) => /LinkedIn/.test(line)));
  assert.ok(linkedin.tasks[11].extras.some((line) => /5 hours/.test(line)));
  assert.ok(!instagram.tasks[11].extras.some((line) => /5 hours/.test(line)));
  assert.match(instagram.tasks[1].body, /independent bakeries/);
  assert.ok(!JSON.stringify(instagram.tasks).includes('{{'));
});

test('guide strings stay WinAnsi compatible after tailoring', () => {
  const tailored = tailorGuide({ ...base, name: 'Sofía Ramírez', niche: 'cafés' });
  for (const task of tailored.tasks) {
    for (const text of [task.title, task.body, ...task.extras]) {
      const clean = sanitiseWinAnsi(text);
      assert.equal(clean, sanitiseWinAnsi(clean));
      assert.ok(!/[^\x00-\xff]/.test(clean), text);
    }
  }
});

test('preview PDF is cover plus Setup and leaks no Launch or Scale tasks', () => {
  const pdf = generateGuidePdf(base, { preview: true });
  const text = pdf.toString('latin1');
  assert.equal(pdf.subarray(0, 8).toString('latin1'), '%PDF-1.4');
  assert.ok(/preview/i.test(text));
  assert.ok(text.includes(sanitiseWinAnsi(marketingAgency.tasks[0].title)));
  assert.ok(text.includes(sanitiseWinAnsi(marketingAgency.tasks[39].title)));
  assert.ok(!text.includes(sanitiseWinAnsi(marketingAgency.tasks[40].title)));
  assert.ok(!text.includes(sanitiseWinAnsi(marketingAgency.tasks[99].title)));
  assert.match(text, /promise of clients, income, or results/i);
  assert.ok(pageCount(pdf) >= 2);
});

test('full PDF contains all 100 tailored tasks and the disclaimer', () => {
  const pdf = generateGuidePdf(base);
  const text = pdf.toString('latin1');
  assert.ok(text.includes(sanitiseWinAnsi(marketingAgency.tasks[0].title)));
  assert.ok(text.includes(sanitiseWinAnsi(marketingAgency.tasks[40].title)));
  assert.ok(text.includes(sanitiseWinAnsi(marketingAgency.tasks[99].title)));
  assert.ok(text.includes('independent bakeries'));
  assert.ok(text.includes('Leeds'));
  assert.match(text, /promise of clients, income, or results/i);
  assert.ok(pageCount(pdf) > pageCount(generateGuidePdf(base, { preview: true })));
});

test('guide PDFs are deterministic', () => {
  assert.ok(generateGuidePdf(base).equals(generateGuidePdf({ ...base })));
  assert.ok(!generateGuidePdf(base).equals(generateGuidePdf({ ...base, niche: 'florists' })));
});

test('the six weekly workbook skins still generate', () => {
  const answers = {
    skin: 'study-sprint', name: 'Maya Tan', goal: 'Exam', why: 'Because it matters.',
    startDate: '2027-01-04', weeks: 4, days: ['Mon'], minutes: 30, obstacle: 'Phone', adult: true,
  };
  for (const skin of Object.values(SKINS)) {
    const pdf = generateWorkbookPdf({ ...answers, skin: skin.slug });
    assert.equal(pageCount(pdf), 12, skin.slug);
  }
});
