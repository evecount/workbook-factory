// The workbook engine: answers in, a dated fill-in PDF out.
//
// Deterministic and offline by design. The same answers always make the
// same book, byte for byte: no AI, no keys, no clock, no randomness. A
// short chat collects the answers (see QUESTIONS), a skin supplies the
// themes and prompts, and this file does the layout.
//
// Book shape:
//   cover · how to use (with your answers) · map and tracker ·
//   for each week: a dated plan page and a journal page · final review
// Preview shape: cover · how to use · week 1 plan, marked as a preview on
// every page, and containing nothing from later weeks.

import { SKINS } from './skins.mjs';
import { A4, PdfPage, buildPdf, sanitiseWinAnsi, textWidth, wrapText } from './pdf.mjs';

export const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const ANSWER_LIMITS = { name: 50, goal: 140, why: 200, obstacle: 140 };

/**
 * The deterministic chat, as metadata. The frontend asks these in order;
 * `goal` takes its wording from the chosen skin's goalLabel/goalExample.
 */
export const QUESTIONS = [
  { id: 'skin', key: 'skin', type: 'skin', required: true, prompt: 'Which workbook shall we make you?' },
  { id: 'name', key: 'name', type: 'text', required: true, maxLength: ANSWER_LIMITS.name, prompt: 'What name goes on the cover?' },
  { id: 'goal', key: 'goal', type: 'text', required: true, maxLength: ANSWER_LIMITS.goal, prompt: null, promptFrom: 'skin.goalLabel', exampleFrom: 'skin.goalExample' },
  { id: 'why', key: 'why', type: 'text', required: true, maxLength: ANSWER_LIMITS.why, prompt: 'Why does this matter to you, really?' },
  { id: 'startDate', key: 'startDate', type: 'date', required: true, prompt: 'When do you want to start?' },
  { id: 'weeks', key: 'weeks', type: 'choice', required: true, options: [4, 8, 12], prompt: 'How many weeks shall the book run?' },
  { id: 'days', key: 'days', type: 'multi-choice', required: true, options: [...DAYS], prompt: 'Which days can you actually show up?' },
  { id: 'minutes', key: 'minutes', type: 'choice', required: true, options: [15, 30, 45, 60], prompt: 'How long is one session, honestly?' },
  { id: 'obstacle', key: 'obstacle', type: 'text', required: true, maxLength: ANSWER_LIMITS.obstacle, prompt: 'What tends to get in the way?' },
  { id: 'adult', key: 'adult', type: 'confirm', required: true, prompt: 'And you are 18 or over? These workbooks are made for adults.' },
];

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function invalid(field, message) {
  const error = new Error(message);
  error.status = 422;
  error.field = field;
  return error;
}

function cleanText(input, field, label) {
  const raw = input[field];
  if (typeof raw !== 'string') throw invalid(field, `${label} is required.`);
  const value = sanitiseWinAnsi(raw).replace(/\s+/g, ' ').trim();
  if (!value) throw invalid(field, `${label} is required.`);
  if (value.length > ANSWER_LIMITS[field]) {
    throw invalid(field, `${label} must be ${ANSWER_LIMITS[field]} characters or fewer.`);
  }
  return value;
}

function cleanChoice(input, field, options, label) {
  const raw = input[field];
  const value = typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : raw;
  if (!options.includes(value)) {
    throw invalid(field, `${label} must be one of ${options.join(', ')}.`);
  }
  return value;
}

function cleanStartDate(input) {
  const raw = input.startDate;
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) {
    throw invalid('startDate', 'Start date must be a date in YYYY-MM-DD form.');
  }
  const value = raw.trim();
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  const real = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  if (!real || year < 2000 || year > 2100) {
    throw invalid('startDate', 'Start date must be a real date between 2000 and 2100.');
  }
  return value;
}

function cleanDays(input) {
  if (!Array.isArray(input.days) || input.days.length === 0) {
    throw invalid('days', 'Choose at least one day.');
  }
  const chosen = new Set();
  for (const entry of input.days) {
    const match = typeof entry === 'string'
      ? DAYS.find((day) => day.toLowerCase() === entry.trim().slice(0, 3).toLowerCase())
      : null;
    if (!match) throw invalid('days', `Days must be chosen from ${DAYS.join(', ')}.`);
    chosen.add(match);
  }
  return DAYS.filter((day) => chosen.has(day));
}

/**
 * Normalise raw answers from the chat, or throw an Error with .status 422
 * (and .field naming the problem). Adults only, capped lengths, strings
 * sanitised for WinAnsi so what validates is exactly what prints.
 */
export function validateAnswers(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw invalid('answers', 'Answers must be an object.');
  }
  const skin = typeof input.skin === 'string' ? input.skin.trim() : '';
  if (!SKINS[skin]) throw invalid('skin', 'Choose one of the workbooks on offer.');
  if (input.adult !== true) {
    throw invalid('adult', 'These workbooks are for adults; please confirm you are 18 or over.');
  }
  return {
    skin,
    name: cleanText(input, 'name', 'Your name'),
    goal: cleanText(input, 'goal', 'Your goal'),
    why: cleanText(input, 'why', 'Why it matters'),
    startDate: cleanStartDate(input),
    weeks: cleanChoice(input, 'weeks', [4, 8, 12], 'Weeks'),
    days: cleanDays(input),
    minutes: cleanChoice(input, 'minutes', [15, 30, 45, 60], 'Minutes per session'),
    obstacle: cleanText(input, 'obstacle', 'What gets in the way'),
    adult: true,
  };
}

// ---------------------------------------------------------------------------
// Dates (all UTC, so the book never depends on where the server sits)
// ---------------------------------------------------------------------------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function addDays(date, n) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + n));
}
const dayName = (date) => DAYS[(date.getUTCDay() + 6) % 7];
const shortDate = (date) => `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
const longDate = (date) => `${shortDate(date)} ${date.getUTCFullYear()}`;
const dateRange = (a, b) =>
  a.getUTCFullYear() === b.getUTCFullYear()
    ? `${shortDate(a)} \u2013 ${longDate(b)}`
    : `${longDate(a)} \u2013 ${longDate(b)}`;

/**
 * Each week runs seven days from the start date, so every chosen day occurs
 * exactly once per week, in calendar order, whatever day the book starts on.
 */
function buildSchedule(answers) {
  const [y, m, d] = answers.startDate.split('-').map(Number);
  const start = new Date(Date.UTC(y, m - 1, d));
  const weeks = [];
  for (let w = 0; w < answers.weeks; w += 1) {
    const weekStart = addDays(start, w * 7);
    const sessions = [];
    for (let offset = 0; offset < 7; offset += 1) {
      const date = addDays(weekStart, offset);
      if (answers.days.includes(dayName(date))) sessions.push(date);
    }
    weeks.push({ number: w + 1, start: weekStart, end: addDays(weekStart, 6), sessions });
  }
  return { start, end: addDays(start, answers.weeks * 7 - 1), weeks };
}

// ---------------------------------------------------------------------------
// Layout system
// ---------------------------------------------------------------------------

const W = A4.width;
const H = A4.height;
const MARGIN = 56;
const CONTENT = W - MARGIN * 2;
const RIGHT = W - MARGIN;
const FOOTER_Y = 800;

const INK = [0.14, 0.16, 0.19];
const MUTED = [0.43, 0.46, 0.51];
const RULE = [0.83, 0.84, 0.86];
const PAPER = [0.985, 0.975, 0.945];
const WHITE = [1, 1, 1];

const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

function palette(skin) {
  return {
    accent: skin.accent,
    dark: mix(skin.accent, INK, 0.32),
    tint: mix(skin.accent, WHITE, 0.92),
    tintStrong: mix(skin.accent, WHITE, 0.8),
  };
}

/** Wrapped text block. `top` is the top of the first line; returns the bottom. */
function block(page, str, x, top, width, style = {}) {
  const size = style.size ?? 11;
  const leading = style.leading ?? size * 1.45;
  const lines = wrapText(str, width, style);
  lines.forEach((line, i) => page.text(line, x, top + size + i * leading, style));
  return top + Math.max(lines.length, 1) * leading;
}

function blockHeight(str, width, style = {}) {
  const size = style.size ?? 11;
  const leading = style.leading ?? size * 1.45;
  return Math.max(wrapText(str, width, style).length, 1) * leading;
}

function kicker(page, str, x, top, color, align = 'left') {
  page.text(str.toUpperCase(), x, top + 8.5, {
    font: 'bold', size: 8.5, color, letterSpacing: 1.7, align,
  });
}

function pill(page, str, x, top, { fill, color = WHITE, align = 'left' }) {
  const style = { font: 'bold', size: 8.5, letterSpacing: 1.2 };
  const label = str.toUpperCase();
  const width = textWidth(label, style) + 20;
  const left = align === 'right' ? x - width : x;
  page.roundedRect(left, top, width, 19, 9.5, { fill });
  page.text(label, left + 10, top + 13.5, { ...style, color });
  return width;
}

function checkbox(page, x, top, size, color) {
  page.roundedRect(x, top, size, size, 3.5, { fill: WHITE, stroke: color, lineWidth: 1.2 });
}

function ruledLines(page, x, top, width, count, gap = 24) {
  for (let i = 0; i < count; i += 1) {
    page.line(x, top + i * gap, x + width, top + i * gap, { stroke: RULE, lineWidth: 0.8 });
  }
  return top + (count - 1) * gap;
}

function ratingRow(page, label, x, top, colors, count = 5) {
  page.text(label, x, top + 15, { font: 'bold', size: 10.5, color: INK });
  const r = 12;
  const startX = x + 175;
  for (let i = 0; i < count; i += 1) {
    const cx = startX + i * 54 + r;
    page.circle(cx, top + 11, r, { fill: WHITE, stroke: colors.accent, lineWidth: 1.1 });
    page.text(String(i + 1), cx, top + 15, { font: 'bold', size: 10, color: colors.dark, align: 'center' });
  }
  return top + 24;
}

function clip(str, max) {
  if (str.length <= max) return str;
  const cut = str.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trim()}\u2026`;
}

const listWords = (items) =>
  items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

function pageShell(ctx, rightLabel) {
  const page = new PdfPage();
  page.rect(0, 0, W, H, { fill: WHITE });
  page.rect(0, 0, W, 7, { fill: ctx.colors.accent });
  kicker(page, ctx.skin.title, MARGIN, 40, ctx.colors.accent);
  if (rightLabel) kicker(page, rightLabel, RIGHT, 40, MUTED, 'right');
  return page;
}

function addFooter(ctx, page, number, total) {
  page.line(MARGIN, FOOTER_Y - 14, RIGHT, FOOTER_Y - 14, { stroke: RULE, lineWidth: 0.7 });
  page.text(ctx.preview ? `${ctx.skin.title} \u00b7 preview` : ctx.skin.title,
    MARGIN, FOOTER_Y + 4, { size: 8.5, color: MUTED });
  page.text(`${number} / ${total}`, RIGHT, FOOTER_Y + 4,
    { font: 'bold', size: 8.5, color: MUTED, align: 'right' });
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

function coverPage(ctx) {
  const { skin, answers, colors, schedule } = ctx;
  const page = new PdfPage();
  page.rect(0, 0, W, H, { fill: PAPER });
  // A quiet burst of the skin's colour, top right, bleeding off the page.
  page.circle(W - 30, 40, 190, { fill: colors.tintStrong });
  page.circle(W - 30, 40, 132, { stroke: colors.accent, lineWidth: 1.2 });
  page.circle(W - 30, 40, 74, { fill: colors.accent });
  page.rect(0, 0, 10, H, { fill: colors.accent });

  let y = 108;
  if (ctx.preview) {
    pill(page, 'Preview', MARGIN, y - 34, { fill: colors.dark });
  }
  kicker(page, 'A fill-in workbook, made for one person', MARGIN, y, colors.accent);
  y += 22;
  y = block(page, skin.title, MARGIN, y, 440, { font: 'bold', size: 39, leading: 43, color: INK });
  y += 10;
  y = block(page, skin.tagline, MARGIN, y, 400, { font: 'oblique', size: 13.5, leading: 19, color: MUTED });
  y += 22;
  page.rect(MARGIN, y, 54, 3.5, { fill: colors.accent });
  y += 34;

  // The made-for card, sized to whatever the buyer actually wrote.
  const cardX = MARGIN;
  const cardW = CONTENT;
  const inner = cardW - 44;
  const nameStyle = { font: 'bold', size: 19, leading: 23, color: INK };
  const goalStyle = { size: 12.5, leading: 18, color: INK };
  const cardH = 24 + 16 + blockHeight(answers.name, inner, nameStyle)
    + 14 + 16 + blockHeight(answers.goal, inner, goalStyle) + 22;
  page.roundedRect(cardX, y, cardW, cardH, 12, { fill: WHITE, stroke: colors.tintStrong, lineWidth: 1.2 });
  page.rect(cardX, y + 14, 4, cardH - 28, { fill: colors.accent });
  let cy = y + 24;
  kicker(page, 'Made for', cardX + 24, cy, colors.accent);
  cy += 16;
  cy = block(page, answers.name, cardX + 24, cy, inner, nameStyle);
  cy += 14;
  kicker(page, 'Your goal', cardX + 24, cy, colors.accent);
  cy += 16;
  block(page, answers.goal, cardX + 24, cy, inner, goalStyle);
  y += cardH + 30;

  kicker(page, 'Why it matters', MARGIN, y, colors.accent);
  y = block(page, answers.why, MARGIN, y + 18, CONTENT - 50,
    { font: 'oblique', size: 11.5, leading: 17, color: MUTED });
  y += 22;

  if (ctx.preview) {
    y = block(page,
      'This preview holds the cover, how to use the book, and your week 1 plan. ' +
      'The full workbook adds the map and tracker, every remaining week, a journal page per week, and the final review.',
      MARGIN, y, CONTENT - 30, { font: 'bold', size: 10, leading: 14.5, color: colors.dark });
    y += 22;
  }

  // Dates and rhythm, anchored near the foot of the cover.
  const metaY = 684;

  // One dot per session in the book, when the cover has room for them.
  const totalSessions = answers.weeks * answers.days.length;
  const dotsPerRow = 28;
  const dotRows = Math.ceil(totalSessions / dotsPerRow);
  if (y + 18 + dotRows * 17 < metaY - 42) {
    kicker(page, `${totalSessions} sessions, one dot each`, MARGIN, y, MUTED);
    for (let i = 0; i < totalSessions; i += 1) {
      page.circle(
        MARGIN + 5 + (i % dotsPerRow) * 17,
        y + 30 + Math.floor(i / dotsPerRow) * 17,
        4.5,
        i % answers.days.length === 0 ? { fill: colors.accent } : { fill: colors.tintStrong },
      );
    }
  }
  page.line(MARGIN, metaY - 22, RIGHT, metaY - 22, { stroke: colors.tintStrong, lineWidth: 1 });
  const columns = [
    ['Dates', dateRange(schedule.start, schedule.end)],
    ['Rhythm', `${listWords(answers.days)} \u00b7 ${answers.minutes} minutes`],
    ['The book', `${answers.weeks} weeks \u00b7 ${answers.weeks * answers.days.length} sessions`],
  ];
  const colW = CONTENT / 3;
  columns.forEach(([label, value], i) => {
    const x = MARGIN + i * colW;
    kicker(page, label, x, metaY, colors.accent);
    block(page, value, x, metaY + 18, colW - 18, { font: 'bold', size: 11, leading: 15, color: INK });
  });
  return page;
}

function howToPage(ctx) {
  const { skin, answers, colors, schedule } = ctx;
  const page = pageShell(ctx, ctx.preview ? 'Preview' : 'Start here');
  let y = 76;
  y = block(page, 'How to use this book', MARGIN, y, CONTENT,
    { font: 'bold', size: 26, leading: 30, color: INK });
  y += 8;
  y = block(page,
    `${skin.ritual} Each week runs seven days from ${longDate(schedule.start)}, ` +
    `with a session on ${listWords(answers.days)}. Print it, or keep it on a tablet and write on the pages.`,
    MARGIN, y, CONTENT, { size: 11, leading: 16.5, color: MUTED });
  y += 20;

  const steps = [
    ['Show up', `On each dated day, do the one session written there. ${answers.minutes} minutes, timer on, nothing else.`],
    ['Tick it off', 'Tick the box and write one honest line about it. Small and done beats grand and planned.'],
    ['Review weekly', 'At the end of each week, fill the journal page. Five quiet minutes is plenty.'],
  ];
  const stepW = (CONTENT - 24) / 3;
  const stepStyle = { size: 9.8, leading: 14, color: MUTED };
  const stepH = Math.max(...steps.map(([, text]) => blockHeight(text, stepW - 28, stepStyle))) + 82;
  steps.forEach(([title, text], i) => {
    const x = MARGIN + i * (stepW + 12);
    page.roundedRect(x, y, stepW, stepH, 10, { fill: colors.tint });
    page.circle(x + 24, y + 24, 11, { fill: colors.accent });
    page.text(String(i + 1), x + 24, y + 28, { font: 'bold', size: 10.5, color: WHITE, align: 'center' });
    page.text(title, x + 14, y + 56, { font: 'bold', size: 11.5, color: INK });
    block(page, text, x + 14, y + 64, stepW - 28, stepStyle);
  });
  y += stepH + 26;

  // Your answers, exactly as given, so the book keeps its promises visible.
  const fields = [
    ['Made for', answers.name],
    ['Your goal', answers.goal],
    ['Why it matters', answers.why],
    ['What tends to get in the way', answers.obstacle],
    ['Your rhythm', `${answers.weeks} weeks from ${longDate(schedule.start)} \u00b7 ${listWords(answers.days)} \u00b7 ${answers.minutes} minutes a session`],
  ];
  const valueStyle = { size: 11, leading: 15.5, color: INK };
  const inner = CONTENT - 44;
  const fieldsH = fields.reduce(
    (sum, [, value]) => sum + 15 + blockHeight(value, inner, valueStyle) + 12, 0);
  const cardH = 26 + 30 + fieldsH + 8;
  page.roundedRect(MARGIN, y, CONTENT, cardH, 12, { fill: WHITE, stroke: RULE, lineWidth: 1.1 });
  page.rect(MARGIN, y + 14, 4, cardH - 28, { fill: colors.accent });
  let cy = y + 24;
  page.text('Your answers', MARGIN + 24, cy + 15, { font: 'bold', size: 15, color: INK });
  cy += 34;
  for (const [label, value] of fields) {
    kicker(page, label, MARGIN + 24, cy, colors.accent);
    cy += 15;
    cy = block(page, value, MARGIN + 24, cy, inner, valueStyle);
    cy += 12;
  }
  y += cardH + 20;

  if (ctx.preview) {
    y = block(page,
      'Preview: the next page is your week 1 plan. The full book continues with the map and tracker, ' +
      'every week\u2019s plan and journal pages, and a final review.',
      MARGIN, y, CONTENT, { font: 'bold', size: 10, leading: 14.5, color: colors.dark });
    y += 12;
  }
  // The disclaimer sits at the foot; any real space above it becomes the
  // first thing the buyer writes in the book.
  const disclaimerStyle = { font: 'oblique', size: 8.8, leading: 12.5, color: MUTED };
  const disclaimerY = FOOTER_Y - 26 - blockHeight(skin.disclaimer, CONTENT, disclaimerStyle);
  if (disclaimerY - y > 80) {
    y = block(page, 'Before you start: what would make these weeks a success?',
      MARGIN, y + 6, CONTENT, { font: 'bold', size: 11.5, leading: 15, color: INK });
    const lines = Math.min(4, Math.floor((disclaimerY - 16 - (y + 20)) / 23) + 1);
    if (lines >= 2) ruledLines(page, MARGIN, y + 20, CONTENT, lines, 23);
  }
  block(page, skin.disclaimer, MARGIN, Math.max(y, disclaimerY), CONTENT, disclaimerStyle);
  return page;
}

function trackerPage(ctx) {
  const { skin, answers, colors, schedule } = ctx;
  const page = pageShell(ctx, 'Map and tracker');
  let y = 76;
  y = block(page, 'Your map and tracker', MARGIN, y, CONTENT,
    { font: 'bold', size: 26, leading: 30, color: INK });
  y += 8;
  y = block(page,
    `${answers.weeks} weeks, ${answers.weeks * answers.days.length} sessions, one box each. ` +
    'Tick them here as well as on the week pages; a filling grid is its own encouragement.',
    MARGIN, y, CONTENT, { size: 11, leading: 16.5, color: MUTED });
  y += 22;

  const themeX = MARGIN + 42;
  const datesX = MARGIN + 252;
  const boxesX = MARGIN + 352;
  kicker(page, 'Wk', MARGIN + 4, y, MUTED);
  kicker(page, 'Theme', themeX, y, MUTED);
  kicker(page, 'Dates', datesX, y, MUTED);
  kicker(page, 'Sessions', boxesX, y, MUTED);
  y += 18;
  page.line(MARGIN, y, RIGHT, y, { stroke: colors.accent, lineWidth: 1.4 });
  y += 6;

  const available = FOOTER_Y - 40 - y;
  const rowH = Math.min(72, Math.max(38, Math.floor(available / answers.weeks)));
  schedule.weeks.forEach((week, i) => {
    const top = y + i * rowH;
    if (i % 2 === 0) page.roundedRect(MARGIN - 6, top, CONTENT + 12, rowH - 4, 8, { fill: colors.tint });
    const mid = top + (rowH - 4) / 2;
    page.circle(MARGIN + 13, mid, 12, { fill: colors.accent });
    page.text(String(week.number), MARGIN + 13, mid + 4,
      { font: 'bold', size: 10.5, color: WHITE, align: 'center' });
    const themeStyle = { font: 'bold', size: 10.8, leading: 13.5, color: INK };
    const themeH = blockHeight(skin.themes[i], datesX - themeX - 14, themeStyle);
    block(page, skin.themes[i], themeX, mid - themeH / 2, datesX - themeX - 14, themeStyle);
    page.text(`${shortDate(week.start)} \u2013 ${shortDate(week.end)}`, datesX, mid + 3.5,
      { size: 9.8, color: MUTED });
    week.sessions.forEach((_, s) => {
      checkbox(page, boxesX + s * 19, mid - 7.5, 15, colors.accent);
    });
  });
  y += answers.weeks * rowH + 18;

  // Short books leave room; give it to the buyer rather than to whitespace.
  if (FOOTER_Y - 46 - y > 96) {
    kicker(page, 'Notes for the road', MARGIN, y, colors.accent);
    const lines = Math.floor((FOOTER_Y - 46 - (y + 34)) / 24) + 1;
    ruledLines(page, MARGIN, y + 34, CONTENT, Math.max(2, lines), 24);
  }
  return page;
}

function weekPlanPage(ctx, week) {
  const { skin, answers, colors } = ctx;
  const i = week.number - 1;
  const page = pageShell(ctx, ctx.preview ? 'Preview' : `Week ${week.number} of ${answers.weeks}`);
  let y = 74;
  page.text(`Week ${week.number}`, MARGIN, y + 30, { font: 'bold', size: 30, color: INK });
  page.text(dateRange(week.start, week.end), RIGHT, y + 30,
    { font: 'bold', size: 11, color: MUTED, align: 'right' });
  y += 44;
  y = block(page, skin.themes[i], MARGIN, y, CONTENT,
    { font: 'bold', size: 16.5, leading: 20, color: colors.dark });
  y += 14;

  // Focus card: the week's note, then the buyer's own goal and obstacle,
  // clipped for the weekly reminder (the full words live on page 2).
  const noteStyle = { size: 10.8, leading: 15.5, color: INK };
  const smallStyle = { size: 9.6, leading: 13.5, color: INK };
  const inner = CONTENT - 40;
  const colW = (inner - 24) / 2;
  const goalText = clip(answers.goal, 92);
  const obstacleText = `${clip(answers.obstacle, 72)} \u2014 shrink the session, do not skip it.`;
  const colsH = Math.max(blockHeight(goalText, colW, smallStyle), blockHeight(obstacleText, colW, smallStyle));
  const cardH = 18 + blockHeight(skin.themeNotes[i], inner, noteStyle) + 14 + 15 + colsH + 16;
  page.roundedRect(MARGIN, y, CONTENT, cardH, 12, { fill: colors.tint });
  let cy = y + 18;
  cy = block(page, skin.themeNotes[i], MARGIN + 20, cy, inner, noteStyle);
  cy += 14;
  page.line(MARGIN + 20, cy - 6, RIGHT - 20, cy - 6, { stroke: colors.tintStrong, lineWidth: 1 });
  kicker(page, 'Your goal', MARGIN + 20, cy, colors.accent);
  kicker(page, 'If it wobbles', MARGIN + 20 + colW + 24, cy, colors.accent);
  cy += 15;
  block(page, goalText, MARGIN + 20, cy, colW, smallStyle);
  block(page, obstacleText, MARGIN + 20 + colW + 24, cy, colW, smallStyle);
  y += cardH + 24;

  kicker(page, `Sessions \u00b7 ${answers.minutes} minutes each`, MARGIN, y, MUTED);
  y += 20;

  const sessions = week.sessions;
  const available = FOOTER_Y - 34 - y;
  const rowH = Math.min(92, Math.floor(available / sessions.length));
  const textX = MARGIN + 108;
  const taskW = RIGHT - textX - 64;
  sessions.forEach((date, s) => {
    const top = y + s * rowH;
    const session = skin.sessions[(s + i) % skin.sessions.length];
    if (s > 0) page.line(MARGIN, top - 4, RIGHT, top - 4, { stroke: RULE, lineWidth: 0.7 });
    checkbox(page, MARGIN, top + 2, 19, colors.accent);
    kicker(page, dayName(date), MARGIN + 34, top + 1, colors.accent);
    page.text(shortDate(date), MARGIN + 34, top + 30, { font: 'bold', size: 11.5, color: INK });
    page.text(session.verb, textX, top + 14, { font: 'bold', size: 12.5, color: INK });
    pill(page, `${answers.minutes} min`, RIGHT, top, { fill: colors.tintStrong, color: colors.dark, align: 'right' });
    const taskBottom = block(page, session.task, textX, top + 20, taskW,
      { size: 10.2, leading: 14, color: MUTED });
    // A line to write on, whenever the row is tall enough to hold one.
    if (top + rowH - taskBottom >= 30) {
      page.line(textX, taskBottom + 22, RIGHT, taskBottom + 22,
        { stroke: RULE, lineWidth: 0.8, dash: [2, 3] });
    }
  });
  y += sessions.length * rowH + 14;

  if (FOOTER_Y - 40 - y > 58) {
    kicker(page, 'Notes from the week', MARGIN, y, colors.accent);
    const lines = Math.floor((FOOTER_Y - 40 - (y + 34)) / 24) + 1;
    ruledLines(page, MARGIN, y + 34, CONTENT, Math.max(2, lines), 24);
  }
  return page;
}

const REVIEW_PROMPTS = [
  'What worked this week, and how will you make it happen again?',
  'What got in the way, honestly, and what is the smallest fix?',
  'What are you proud of that nobody else saw?',
  'What would make next week easier to start?',
  'What did you learn about your own rhythm this week?',
  'One thing to stop, one to keep, one to try.',
  'Which session mattered most, and why that one?',
  'What does next week need less of?',
];

function journalPage(ctx, week) {
  const { skin, answers, colors } = ctx;
  const i = week.number - 1;
  const page = pageShell(ctx, `Week ${week.number} of ${answers.weeks}`);
  let y = 74;
  page.text(`Week ${week.number} journal`, MARGIN, y + 28, { font: 'bold', size: 26, color: INK });
  page.text(dateRange(week.start, week.end), RIGHT, y + 28,
    { font: 'bold', size: 11, color: MUTED, align: 'right' });
  y += 42;
  y = block(page, skin.themes[i], MARGIN, y, CONTENT,
    { font: 'oblique', size: 12, leading: 15, color: colors.dark });
  y += 18;

  const prompts = [
    skin.prompts[i % skin.prompts.length],
    REVIEW_PROMPTS[(i * 2) % REVIEW_PROMPTS.length],
    REVIEW_PROMPTS[(i * 2 + 1) % REVIEW_PROMPTS.length],
  ];
  for (const prompt of prompts) {
    y = block(page, prompt, MARGIN, y, CONTENT,
      { font: 'bold', size: 11.5, leading: 15, color: INK });
    y = ruledLines(page, MARGIN, y + 20, CONTENT, 4, 23) + 26;
  }

  // Rating circles: circle a number, no writing required.
  const cardH = 24 + 18 + skin.ratingLabels.length * 36 + 10;
  page.roundedRect(MARGIN, y, CONTENT, cardH, 12, { fill: colors.tint });
  kicker(page, 'Circle where the week landed', MARGIN + 20, y + 18, colors.accent);
  let cy = y + 44;
  for (const label of skin.ratingLabels) {
    ratingRow(page, label, MARGIN + 20, cy, colors, 5);
    cy += 36;
  }
  y += cardH + 24;

  const last = week.number === answers.weeks;
  page.text(last ? 'One intention to carry into the final review:' : 'One intention for next week:',
    MARGIN, y + 12, { font: 'bold', size: 11.5, color: INK });
  page.line(MARGIN, y + 38, RIGHT, y + 38, { stroke: RULE, lineWidth: 0.8 });
  return page;
}

function finalPage(ctx) {
  const { skin, answers, colors, schedule } = ctx;
  const page = pageShell(ctx, 'Final review');
  let y = 76;
  y = block(page, 'The final review', MARGIN, y, CONTENT,
    { font: 'bold', size: 26, leading: 30, color: INK });
  y += 10;

  const goalStyle = { font: 'oblique', size: 12, leading: 17, color: INK };
  const inner = CONTENT - 40;
  const cardH = 20 + 16 + blockHeight(answers.goal, inner, goalStyle) + 18;
  page.roundedRect(MARGIN, y, CONTENT, cardH, 12, { fill: colors.tint });
  kicker(page, `What you set out to do \u00b7 ${dateRange(schedule.start, schedule.end)}`,
    MARGIN + 20, y + 18, colors.accent);
  block(page, answers.goal, MARGIN + 20, y + 38, inner, goalStyle);
  y += cardH + 24;

  const prompts = [
    'What actually changed over these weeks? Point at the evidence.',
    'Which week or session did the most work, and what made it different?',
    'What happens next: another round, a harder version, or a deliberate rest?',
  ];
  for (const prompt of prompts) {
    y = block(page, prompt, MARGIN, y, CONTENT,
      { font: 'bold', size: 11.5, leading: 15, color: INK });
    y = ruledLines(page, MARGIN, y + 20, CONTENT, 4, 23) + 24;
  }

  kicker(page, 'Circle it: where you were, where you are', MARGIN, y, colors.accent);
  y += 20;
  ratingRow(page, 'Week 1 you', MARGIN, y, colors, 5);
  y += 38;
  ratingRow(page, 'You, now', MARGIN, y, colors, 5);
  y += 52;
  block(page,
    `${answers.name.split(' ')[0]}, the book ends here; the rhythm does not have to. ` +
    `${skin.ritual}`,
    MARGIN, Math.min(y, FOOTER_Y - 70), CONTENT,
    { font: 'oblique', size: 10.5, leading: 15.5, color: MUTED });
  return page;
}

// ---------------------------------------------------------------------------
// The engine
// ---------------------------------------------------------------------------

/**
 * Generate the workbook PDF for validated (or raw) answers.
 * With { preview: true }: cover, how to use, and the week 1 plan only,
 * marked as a preview throughout, with no later week anywhere in the file.
 * Returns a Buffer; identical answers give identical bytes.
 */
export function generateWorkbookPdf(input, { preview = false } = {}) {
  const answers = validateAnswers(input);
  const skin = SKINS[answers.skin];
  const ctx = {
    skin,
    answers,
    colors: palette(skin),
    schedule: buildSchedule(answers),
    preview: Boolean(preview),
  };

  const pages = [coverPage(ctx), howToPage(ctx)];
  if (ctx.preview) {
    pages.push(weekPlanPage(ctx, ctx.schedule.weeks[0]));
  } else {
    pages.push(trackerPage(ctx));
    for (const week of ctx.schedule.weeks) {
      pages.push(weekPlanPage(ctx, week), journalPage(ctx, week));
    }
    pages.push(finalPage(ctx));
  }
  pages.forEach((page, i) => addFooter(ctx, page, i + 1, pages.length));

  return buildPdf(pages, {
    title: `${skin.title}${ctx.preview ? ' (preview)' : ''} \u2014 ${answers.name}`,
    author: 'Workbook Factory',
  });
}
