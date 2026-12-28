// Lazy-guide PDF renderer, built on the existing pdf.mjs primitives.
// Preview: cover + Setup (tasks 1-40). Full: cover, how to use, all 100 tasks.
// Deterministic bytes: same answers, same PDF.

import { A4, PdfPage, buildPdf, textWidth, wrapText } from './pdf.mjs';
import { tailorGuide, validateGuideAnswers } from './guide.mjs';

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

function palette(guide) {
  return {
    accent: guide.accent,
    dark: mix(guide.accent, INK, 0.32),
    tint: mix(guide.accent, WHITE, 0.92),
    tintStrong: mix(guide.accent, WHITE, 0.8),
  };
}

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
  page.text(String(str).toUpperCase(), x, top + 8.5, {
    font: 'bold', size: 8.5, color, letterSpacing: 1.7, align,
  });
}

function pill(page, str, x, top, { fill, color = WHITE, align = 'left' }) {
  const style = { font: 'bold', size: 8.5, letterSpacing: 1.2 };
  const label = String(str).toUpperCase();
  const width = textWidth(label, style) + 20;
  const left = align === 'right' ? x - width : x;
  page.roundedRect(left, top, width, 19, 9.5, { fill });
  page.text(label, left + 10, top + 13.5, { ...style, color });
  return width;
}

function checkbox(page, x, top, size, color) {
  page.roundedRect(x, top, size, size, 3.5, { fill: WHITE, stroke: color, lineWidth: 1.2 });
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function longDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

function pageShell(ctx, rightLabel) {
  const page = new PdfPage();
  page.rect(0, 0, W, H, { fill: WHITE });
  page.rect(0, 0, W, 7, { fill: ctx.colors.accent });
  kicker(page, ctx.guide.title, MARGIN, 40, ctx.colors.accent);
  if (rightLabel) kicker(page, rightLabel, RIGHT, 40, MUTED, 'right');
  return page;
}

function addFooter(ctx, page, number, total) {
  page.line(MARGIN, FOOTER_Y - 14, RIGHT, FOOTER_Y - 14, { stroke: RULE, lineWidth: 0.7 });
  page.text(ctx.preview ? `${ctx.guide.title} \u00b7 preview` : ctx.guide.title,
    MARGIN, FOOTER_Y + 4, { size: 8.5, color: MUTED });
  page.text(`${number} / ${total}`, RIGHT, FOOTER_Y + 4,
    { font: 'bold', size: 8.5, color: MUTED, align: 'right' });
}

function coverPage(ctx) {
  const { guide, answers, colors, tailored } = ctx;
  const page = new PdfPage();
  page.rect(0, 0, W, H, { fill: PAPER });
  page.circle(W - 30, 40, 190, { fill: colors.tintStrong });
  page.circle(W - 30, 40, 132, { stroke: colors.accent, lineWidth: 1.2 });
  page.circle(W - 30, 40, 74, { fill: colors.accent });
  page.rect(0, 0, 10, H, { fill: colors.accent });

  let y = 100;
  if (ctx.preview) pill(page, 'Preview', MARGIN, y - 34, { fill: colors.dark });
  kicker(page, 'Lazy Girl Jobs  \u00b7  a 100-task guide', MARGIN, y, colors.accent);
  y += 22;
  y = block(page, guide.title, MARGIN, y, 440, { font: 'bold', size: 32, leading: 36, color: INK });
  y += 8;
  y = block(page, guide.tagline, MARGIN, y, 420, { font: 'oblique', size: 12.5, leading: 17, color: MUTED });
  y += 18;
  page.rect(MARGIN, y, 54, 3.5, { fill: colors.accent });
  y += 28;

  const rows = [
    ['Made for', answers.name],
    ['Niche', answers.niche],
    ['Market', answers.market],
    ['Channel', tailored.values.channel],
    ['Hours a week', `${answers.hours}`],
    ['Start date', longDate(answers.startDate)],
  ];
  const cardH = 28 + rows.length * 28 + 16;
  page.roundedRect(MARGIN, y, CONTENT, cardH, 12, { fill: WHITE, stroke: colors.tintStrong, lineWidth: 1.2 });
  page.rect(MARGIN, y + 14, 4, cardH - 28, { fill: colors.accent });
  let cy = y + 22;
  for (const [label, value] of rows) {
    kicker(page, label, MARGIN + 24, cy, colors.accent);
    const shown = String(value);
    const clipped = shown.length > 42 ? `${shown.slice(0, 40).trim()}\u2026` : shown;
    page.text(clipped, MARGIN + 150, cy + 10, { font: 'bold', size: 12, color: INK });
    cy += 28;
  }
  y += cardH + 24;

  y = block(page, guide.effort, MARGIN, y, CONTENT, { size: 11, leading: 15.5, color: INK });
  y += 10;
  y = block(page, `For: ${guide.buyer}`, MARGIN, y, CONTENT, { size: 11, leading: 15.5, color: MUTED });
  y += 16;

  if (ctx.preview) {
    y = block(page,
      'This preview holds the cover and the Setup stage (tasks 1-40). ' +
      'The full guide unlocks Launch (41-75) and Scale (76-100), tailored to your answers.',
      MARGIN, y, CONTENT, { font: 'bold', size: 10, leading: 14.5, color: colors.dark });
    y += 16;
  }

  const disclaimerStyle = { font: 'oblique', size: 9, leading: 12.5, color: MUTED };
  block(page, guide.disclaimer, MARGIN, Math.max(y, 700), CONTENT, disclaimerStyle);
  return page;
}

function howToPage(ctx) {
  const { guide, answers, colors, tailored } = ctx;
  const page = pageShell(ctx, 'Start here');
  let y = 76;
  y = block(page, 'How to use this guide', MARGIN, y, CONTENT,
    { font: 'bold', size: 26, leading: 30, color: INK });
  y += 8;
  y = block(page,
    `One hundred tasks, three stages. Setup (1-40) builds the agency. Launch (41-75) puts the offer in front of real people. Scale (76-100) makes the work repeatable. Start on ${longDate(answers.startDate)}. Give it ${answers.hours} hours a week.`,
    MARGIN, y, CONTENT, { size: 11, leading: 16.5, color: MUTED });
  y += 18;

  const steps = [
    ['Tick in order', 'Do the next unfinished task. Small and done beats a grand plan left in a drawer.'],
    ['Use your answers', `Every niche, market, channel and hours line has already been filled with ${answers.niche}, ${answers.market}, ${tailored.values.channel} and ${answers.hours} hours.`],
    ['Review each stage', 'At the end of Setup, Launch and Scale there is a review task. Date it before you move on.'],
  ];
  for (const [title, text] of steps) {
    page.roundedRect(MARGIN, y, CONTENT, 62, 10, { fill: colors.tint });
    page.text(title, MARGIN + 16, y + 22, { font: 'bold', size: 12, color: INK });
    block(page, text, MARGIN + 16, y + 28, CONTENT - 32, { size: 10, leading: 13.5, color: MUTED });
    y += 72;
  }

  y += 8;
  const disclaimerStyle = { font: 'oblique', size: 9, leading: 12.5, color: MUTED };
  block(page, guide.disclaimer, MARGIN, y, CONTENT, disclaimerStyle);
  return page;
}

function taskHeight(task) {
  const titleStyle = { font: 'bold', size: 11.5, leading: 15 };
  const bodyStyle = { size: 10, leading: 13.5 };
  const extraStyle = { font: 'oblique', size: 9.4, leading: 12.8 };
  let h = 10 + blockHeight(task.title, CONTENT - 44, titleStyle);
  h += blockHeight(task.body, CONTENT - 44, bodyStyle);
  for (const extra of task.extras) h += 4 + blockHeight(extra, CONTENT - 44, extraStyle);
  return h + 14;
}

function drawTask(ctx, page, task, top) {
  const { colors } = ctx;
  checkbox(page, MARGIN, top + 2, 16, colors.accent);
  page.text(String(task.n).padStart(2, '0'), MARGIN + 24, top + 14, {
    font: 'bold', size: 10, color: colors.dark,
  });
  let y = block(page, task.title, MARGIN + 48, top, CONTENT - 48,
    { font: 'bold', size: 11.5, leading: 15, color: INK });
  y = block(page, task.body, MARGIN + 48, y + 2, CONTENT - 48,
    { size: 10, leading: 13.5, color: MUTED });
  for (const extra of task.extras) {
    y = block(page, extra, MARGIN + 48, y + 3, CONTENT - 48,
      { font: 'oblique', size: 9.4, leading: 12.8, color: colors.dark });
  }
  return y + 12;
}

function stagePages(ctx, stage) {
  const pages = [];
  let page = pageShell(ctx, ctx.preview ? 'Preview' : stage.title);
  let y = 76;
  y = block(page, `${stage.title}  \u00b7  tasks ${stage.from}-${stage.to}`, MARGIN, y, CONTENT,
    { font: 'bold', size: 24, leading: 28, color: INK });
  y += 10;

  const flush = () => {
    pages.push(page);
    page = pageShell(ctx, ctx.preview ? 'Preview' : stage.title);
    y = 76;
  };

  for (const task of stage.tasks) {
    const h = taskHeight(task);
    if (y + h > FOOTER_Y - 28) flush();
    const bottom = drawTask(ctx, page, task, y);
    page.line(MARGIN, bottom - 6, RIGHT, bottom - 6, { stroke: RULE, lineWidth: 0.6 });
    y = bottom;
  }
  pages.push(page);
  return pages;
}

function closePage(ctx) {
  const { guide, answers, colors } = ctx;
  const page = pageShell(ctx, 'Close');
  let y = 76;
  y = block(page, 'You have the list. The work is yours.', MARGIN, y, CONTENT,
    { font: 'bold', size: 24, leading: 28, color: INK });
  y += 12;
  y = block(page,
    `${answers.name.split(' ')[0]}, the hundred tasks end here. Keep the weekly hours, keep the niche honest, and date every review.`,
    MARGIN, y, CONTENT, { size: 12, leading: 17, color: MUTED });
  y += 20;
  block(page, guide.disclaimer, MARGIN, y, CONTENT,
    { font: 'oblique', size: 10, leading: 14, color: colors.dark });
  return page;
}

/**
 * Generate a tailored guide PDF.
 * Preview: cover + Setup stage only, marked as a preview, with no Launch or Scale tasks.
 */
export function generateGuidePdf(input, { preview = false } = {}) {
  const answers = validateGuideAnswers(input);
  const tailored = tailorGuide(answers);
  const ctx = {
    guide: tailored.guide,
    answers,
    tailored,
    colors: palette(tailored.guide),
    preview: Boolean(preview),
  };

  const pages = [coverPage(ctx)];
  if (ctx.preview) {
    pages.push(...stagePages(ctx, tailored.stages[0]));
  } else {
    pages.push(howToPage(ctx));
    for (const stage of tailored.stages) pages.push(...stagePages(ctx, stage));
    pages.push(closePage(ctx));
  }
  pages.forEach((page, i) => addFooter(ctx, page, i + 1, pages.length));

  return buildPdf(pages, {
    title: `${tailored.guide.title}${ctx.preview ? ' (preview)' : ''} \u2014 ${answers.name}`,
    author: 'Workbook Factory',
  });
}

export { validateGuideAnswers };
