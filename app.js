'use strict';

const STORE_KEY = 'workbook-factory:pages-order';
const DIGITAL_LINK = 'https://buy.stripe.com/6oU5kEc1ffG84tM2WSefC06';
const PRINT_LINK = 'https://buy.stripe.com/5kQ8wQaXb65yf8q2WSefC07';
const REFUND = 'Digital downloads are non-refundable once delivered, except in cases of technical error or duplicate charge—email gwen@evecount.com and we\'ll make it right.';

const view = document.getElementById('view');
const items = [...(window.CATALOG.guides || []), ...(window.CATALOG.skins || [])];

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}
function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
function accentOf(item) {
  const a = item && item.accent;
  if (Array.isArray(a) && a.length === 3) {
    return 'rgb(' + a.map((v) => Math.round(v * 255)).join(', ') + ')';
  }
  return null;
}
function itemBySlug(slug) {
  return items.find((item) => item.slug === slug) || null;
}
function stored() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch { return null; }
}
function keep(order) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(order)); } catch { /* private mode */ }
}
function previewHref(slug) { return 'pdfs/' + slug + '-preview.pdf'; }
function fullHref(slug) { return 'pdfs/' + slug + '.pdf'; }

function showHome() {
  clear(view);
  if ((window.CATALOG.guides || []).length) {
    view.appendChild(el('h2', null, 'Lazy Girl Jobs'));
    view.appendChild(el('p', 'muted', '100-task PDF guides. Download a free preview, then buy the digital or print edition.'));
    view.appendChild(cardGrid(window.CATALOG.guides));
  }
  view.appendChild(el('h2', null, 'Weekly workbooks'));
  view.appendChild(el('p', 'muted', 'Fill-in workbooks with dated weeks. The preview is a sample book; the paid file is the full edition.'));
  view.appendChild(cardGrid(window.CATALOG.skins));
  const fine = el('div', 'fine');
  fine.appendChild(el('p', null, 'Digital PDFs are US$9. A print/gift copy is US$29. Pay once. No account, no subscription.'));
  fine.appendChild(el('p', null, REFUND));
  view.appendChild(fine);
}

function cardGrid(list) {
  const grid = el('div', 'grid');
  for (const item of list) {
    const card = el('button', 'card');
    card.type = 'button';
    const accent = accentOf(item);
    if (accent) card.style.setProperty('--skin', accent);
    card.appendChild(el('div', 'band'));
    const body = el('div', 'body');
    body.appendChild(el('h3', null, item.title));
    if (item.tagline) body.appendChild(el('p', 'tagline', item.tagline));
    if (item.effort) body.appendChild(el('p', 'tagline', item.effort));
    if (item.buyer) {
      const p = el('p', 'buyer');
      p.appendChild(el('b', null, 'For: '));
      p.appendChild(document.createTextNode(item.buyer));
      body.appendChild(p);
    }
    card.appendChild(body);
    card.addEventListener('click', () => showSummary(item.slug));
    grid.appendChild(card);
  }
  return grid;
}

function showSummary(slug) {
  const item = itemBySlug(slug);
  if (!item) return showHome();
  clear(view);
  const p = el('section', 'panel');
  const accent = accentOf(item);
  if (accent) p.style.setProperty('--skin', accent);
  p.appendChild(el('div', 'skinband'));
  p.appendChild(el('h2', null, item.title));
  if (item.tagline) p.appendChild(el('p', 'muted', item.tagline));
  if (item.effort) p.appendChild(el('p', 'muted', item.effort));
  if (item.buyer) p.appendChild(el('p', null, 'For: ' + item.buyer));
  p.appendChild(el('p', 'price', 'US$9 digital · US$29 print / gift'));
  const fine = el('div', 'fine');
  fine.appendChild(el('p', null, 'Download the free preview first. These sample PDFs show the book shape; they are not personalised on this static shop.'));
  if (item.disclaimer) fine.appendChild(el('p', null, item.disclaimer));
  fine.appendChild(el('p', null, REFUND));
  p.appendChild(fine);

  const row = el('div', 'row');
  const preview = el('a', 'ghost', 'Free preview PDF');
  preview.href = previewHref(item.slug);
  preview.setAttribute('download', item.slug + '-preview.pdf');
  const digital = el('a', 'primary', 'Buy Digital — US$9');
  digital.href = DIGITAL_LINK;
  digital.addEventListener('click', () => keep({ slug: item.slug, tier: 'digital' }));
  const print = el('a', 'ghost', 'Buy Print / Gift Edition — US$29');
  print.href = PRINT_LINK;
  print.addEventListener('click', () => keep({ slug: item.slug, tier: 'print' }));
  const back = el('button', 'linkish', 'Back to the catalog');
  back.type = 'button';
  back.addEventListener('click', showHome);
  row.appendChild(preview);
  row.appendChild(digital);
  row.appendChild(print);
  row.appendChild(el('span', 'spacer'));
  row.appendChild(back);
  p.appendChild(row);
  view.appendChild(p);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function showPaid(params) {
  clear(view);
  const held = stored() || {};
  const tier = params.get('tier') || held.tier || 'digital';
  const slug = held.slug;
  const item = slug ? itemBySlug(slug) : null;
  const p = el('section', 'panel');
  if (item) {
    const accent = accentOf(item);
    if (accent) p.style.setProperty('--skin', accent);
  }
  p.appendChild(el('div', 'skinband'));
  p.appendChild(el('h2', null, 'Thank you. Your order is ready.'));
  const status = el('p', 'status good', tier === 'print'
    ? 'Print / gift edition confirmed.'
    : 'Digital edition confirmed.');
  p.appendChild(status);

  if (item) {
    p.appendChild(el('p', null, 'Selected: ' + item.title));
    const row = el('div', 'row');
    const download = el('a', 'primary', 'Download ' + item.title);
    download.href = fullHref(item.slug);
    download.setAttribute('download', item.slug + '.pdf');
    row.appendChild(download);
    p.appendChild(row);
    // Start the download immediately for the selected title.
    const auto = document.createElement('a');
    auto.href = fullHref(item.slug);
    auto.setAttribute('download', item.slug + '.pdf');
    document.body.appendChild(auto);
    auto.click();
    auto.remove();
  } else {
    p.appendChild(el('p', null, 'No title was saved in this browser, so here are the digital PDFs for this shop.'));
    const list = el('ul', 'download-list');
    for (const entry of items) {
      const li = el('li');
      const a = el('a', null, entry.title);
      a.href = fullHref(entry.slug);
      a.setAttribute('download', entry.slug + '.pdf');
      li.appendChild(a);
      list.appendChild(li);
    }
    p.appendChild(list);
  }

  if (tier === 'print') {
    const note = el('div', 'notice');
    note.appendChild(el('p', null,
      'For print / gift fulfillment details, email gwen@evecount.com with your Stripe receipt and the title you chose. Your digital PDF is available above while that is arranged.'));
    p.appendChild(note);
  }

  const fine = el('div', 'fine');
  fine.appendChild(el('p', null, REFUND));
  if (params.get('session_id')) {
    fine.appendChild(el('p', null, 'Keep your Stripe receipt. If a download fails, email gwen@evecount.com.'));
  }
  p.appendChild(fine);
  const back = el('button', 'linkish', 'Back to the catalog');
  back.type = 'button';
  back.addEventListener('click', () => {
    history.replaceState({}, '', location.pathname);
    showHome();
  });
  p.appendChild(back);
  view.appendChild(p);
}

const params = new URLSearchParams(location.search);
if (params.get('paid') === '1') showPaid(params);
else showHome();
