# Workbook Factory

Weekly fill-in workbooks, plus a Lazy Girl Jobs catalog of 100-task PDF guides.
Guide #1 is **Start Your Own Marketing Agency** (`marketing-agency`). Further
guides are plain data files under `src/guides/`.

Gwen's shape: books catered to different people, workbooks people fill in,
journals with a short chat back and forth, then the book is made. Sell PDFs.
Pay once, no subscription, no accounts.

Live-ready: preview works with no keys; checkout needs `STRIPE_SECRET_KEY`.
Price IDs default to the US$9 digital and US$29 print prices. Storage falls
back from Turso to Postgres (`DATABASE_URL`) to a local SQLite file.

## The product

Pick a workbook, answer 9 chat questions (name, goal, why, start date,
4/8/12 weeks, days, minutes, obstacle, adult confirm), see a free 3-page
preview PDF, pay once, download the full dated fill-in PDF.

Six skins, one engine: Study Sprint, Lunchtime Launch (founder), Calculus
for ML (topic sequence only, no taught maths), Many Projects, Photo Walks,
Language Practice. Each book: personal cover, how-to-use, map/tracker,
per week a dated plan page with checkboxes and a journal page with prompts,
ruled lines and rating circles, final review. 4 weeks = 12 pages, 8 = 20,
12 = 28. Adults only; no therapy/medical/financial claims, no exam dumps,
no stolen content.

Prices: **US$9 digital** and **US$29 print/gift**. After Stripe Checkout the
buyer returns to `/success?session_id=...` and the server verifies the session
before serving the PDF.

## 17-second demo

0-5s: "Exam in 8 weeks, I study Mon/Wed/Sat, phone is the problem" typed
into the chat. 6s: tap. 7-12s: cover appears with your name and dates, flip
to week 1 checkboxes. 13-17s: tracker grid, "US$9, yours, no subscription."

## Run / test

    node src/main.mjs          # PORT env, default in code; preview works unconfigured
    npm test                   # engine, server, guides, store and email
    node scripts/samples.mjs   # regenerate samples/

Samples in `samples/`: Study Sprint 20pp, Calculus for ML 28pp, Photo Walks
12pp, founder preview 3pp. Render-checked page by page (representative
pages of every sample plus extremes).

## Till

FitYear pattern, simplified: server-side Checkout `mode=payment`, one price
(`STRIPE_PRICE_WORKBOOK`), Stripe receives orderId only, signed idempotent
webhook with amount/currency check, token hash at rest, 402 unpaid, full
refund revokes, rate limits and body caps, JSON store if `DATA_FILE` set.
Env names in `.env.example`. Single instance only.

## Honest limits

- Deterministic templates, not AI: tailoring is name/goal/why/obstacle,
  dates, days, minutes and skin themes. Optional AI later behind a server
  key, only if buyers prove it matters.
- Real Stripe unproven (fake Stripe + locally signed webhooks in tests).
  Same blockers as FitYear: correct Stripe account/test mode, hosting.
- Guide download links can be emailed after payment when Resend is configured.
  Workbook recovery is still the browser token unless a signed link is issued.
- Turso HTTP persistence is used when `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` are set.
- Latin-1 text only in PDFs (no CJK names yet).
- No demand evidence. The demo and the till are the test.
