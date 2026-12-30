// Generate the sample workbooks into samples/.
//
// Three full books in different skins and lengths, plus one preview, so the
// layout can be render-checked exactly as a buyer would receive it.
// Run: node scripts/samples.mjs

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateWorkbookPdf } from '../src/workbook.mjs';
import { generateGuidePdf } from '../src/guidePdf.mjs';

const samplesDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'samples');

export const SAMPLES = [
  {
    file: 'study-sprint-maya-tan.pdf',
    answers: {
      skin: 'study-sprint',
      name: 'Maya Tan',
      goal: 'My end-of-term marketing exam, without the usual last-week panic',
      why: 'I went back to study at 34 to change careers, and I want the grades to show what I can actually do.',
      startDate: '2027-01-04',
      weeks: 8,
      days: ['Mon', 'Wed', 'Sat'],
      minutes: 30,
      obstacle: 'Evenings disappear into my phone after work',
      adult: true,
    },
  },
  {
    file: 'calculus-for-ml-daniel-okafor.pdf',
    answers: {
      skin: 'calculus-for-ml',
      name: 'Daniel Okafor',
      goal: 'Reading ML papers without flinching at the gradients',
      why: 'I build with models every day and I am tired of treating the maths underneath as weather.',
      startDate: '2027-01-05',
      weeks: 12,
      days: ['Tue', 'Thu', 'Fri', 'Sun'],
      minutes: 45,
      obstacle: 'Work runs late and the textbook stays shut',
      adult: true,
    },
  },
  {
    file: 'photo-walks-sofia-ramirez.pdf',
    answers: {
      skin: 'photo-walks',
      name: 'Sofía Ramírez',
      goal: 'A small series of morning light in my neighbourhood',
      why: 'I have lived here six years and barely looked at it. I want photographs that prove I finally did.',
      startDate: '2027-01-09',
      weeks: 4,
      days: ['Sat', 'Sun'],
      minutes: 60,
      obstacle: 'Weekend lie-ins and waiting for perfect weather',
      adult: true,
    },
  },
  {
    file: 'founder-lunch-priya-nair-preview.pdf',
    preview: true,
    answers: {
      skin: 'founder-lunch',
      name: 'Priya Nair',
      goal: 'A one-page offer for my weekend sourdough workshop',
      why: 'Friends keep asking me to teach them. I would like to find out, properly, whether strangers will pay.',
      startDate: '2027-02-01',
      weeks: 8,
      days: ['Mon', 'Tue', 'Thu', 'Fri'],
      minutes: 30,
      obstacle: 'Meetings eat my lunch break whole',
      adult: true,
    },
  },
];

export const GUIDE_SAMPLES = [
  {
    file: 'marketing-agency-amira-chen.pdf',
    answers: {
      guide: 'marketing-agency',
      name: 'Amira Chen',
      email: 'amira@example.test',
      niche: 'independent bakeries',
      market: 'Leeds',
      channel: 'instagram',
      hours: 10,
      startDate: '2027-01-11',
      adult: true,
    },
  },
  {
    file: 'marketing-agency-amira-chen-preview.pdf',
    preview: true,
    answers: {
      guide: 'marketing-agency',
      name: 'Amira Chen',
      email: 'amira@example.test',
      niche: 'independent bakeries',
      market: 'Leeds',
      channel: 'instagram',
      hours: 10,
      startDate: '2027-01-11',
      adult: true,
    },
  },
];

if (import.meta.url === `file://${process.argv[1]}`) {
  await mkdir(samplesDir, { recursive: true });
  for (const { file, answers, preview = false } of SAMPLES) {
    const pdf = generateWorkbookPdf(answers, { preview });
    await writeFile(join(samplesDir, file), pdf);
    console.log(`${file}  ${pdf.length} bytes${preview ? '  (preview)' : ''}`);
  }
  for (const { file, answers, preview = false } of GUIDE_SAMPLES) {
    const pdf = generateGuidePdf(answers, { preview });
    await writeFile(join(samplesDir, file), pdf);
    console.log(`${file}  ${pdf.length} bytes${preview ? '  (preview)' : ''}`);
  }
}
