# AI marketing department

A team of eight AI agents that measures the business, plans campaigns by town, and drafts social
media posts for the owner to approve. It lives in the admin dashboard's **Marketing** tab.

**The one hard rule:** nothing is published to social media unless the owner approved that exact
post (wording, hashtags, link, time, platform and the image's own bytes). Everything else (reports,
research, plans, drafts) runs on its own.

## The launch brief

The team works to the owner's launch brief (`docs/MARKETING_BRIEF.md`): launch on 1 February 2027,
phases before and after it, sellers before buyers until each target suburb has 15 live sales on a
typical weekend, and the brief's link-tracking convention. Set the brief's blanks (target suburbs,
advertising budget and weekly cap, platforms) under **Settings & log**; the **Launch** tab shows the
phase, the target suburbs against 15, activation, retention cohorts and cost per user; the
**Drafts** tab holds the material the team writes for you to use by hand (Facebook group posts,
flyers, outreach scripts, emails, ad campaigns, page copy, Google Veo video prompts).

## The team

| Agent | What it does | Runs |
|---|---|---|
| AI Marketing Director | Reads the figures and specialists' reports, sets measurable objectives, ranks priorities, settles disagreements, writes the owner's reports | every cycle |
| Data Analytics & BI | Measures users, sellers, listings, towns, revenue and campaign attribution **in code** (`lib/marketing/metrics.js`); analyses them with AI weekly/monthly | measures every cycle |
| Regional Growth | Ranks towns by growth potential **in code** (`lib/marketing/regions.js`): seller gap, buyer gap, falling listings, no activity; plans town campaigns | ranks every cycle; plans weekly/monthly |
| Social Media | Plans posts (platform, time, audience, town) from the Director's brief; suggests video ideas | every cycle |
| Creative & Content | Writes finished posts and the words for their branded images; revises posts the owner sends back | every cycle |
| User Acquisition | Registrations: where they come from, separate buyer and seller strategies | weekly, monthly |
| Seller Onboarding | Why people don't list, how to fix it, local partners | weekly, monthly |
| Competitor & Market Research | Web research on the Australian second-hand market (Claude web search) | monthly |

Every figure in a report comes from the measured data. The agents are told to mark each finding
and recommendation as **measured** or **AI estimate**, and the dashboard shows that label.

## Schedule (Melbourne time)

| Cycle | When | What |
|---|---|---|
| Daily | 6:00am | measure, Director, tops up the social calendar to the phase's pace (up to 3 posts), revises posts sent back; emails the owner only if posts are waiting |
| Weekly | Monday 7:00am | plus the four specialists with their drafts, the social calendar (up to 10 posts; from 14 December it covers the whole holiday lull), video ads with Veo prompts, the Monday report |
| Monthly | 1st, 8:00am | plus competitor research, monthly report with objectives for next month |
| Publisher | every 15 minutes | posts approved posts whose time has come (only with publishing switched on) |

No new drafts are made while 12 posts are already waiting, so the queue never piles up.

## How it fits together

```
Cloud Scheduler ─► marketingDailyRun / WeeklyRun / MonthlyRun ─┐
Marketing tab "Run now" ─► marketingRunNow ────────────────────┤
                                                               ▼
                       lib/marketing/service.js  runCycle (one at a time: run lock)
                         │ reads users, garageSales, payments with select():
                         │ dates, suburb, postcode, state, status only
                         ▼
                       lib/marketing/orchestrator.js
                         1 metrics.buildSnapshot   (code)
                         2 regions.rankTowns       (code)
                         3 specialists in parallel (Claude)
                         4 Director                (Claude)
                         5 Social plan → Creative posts → posts.validateDraft (code)
                         6 revisions the owner asked for (Claude)
                         ▼
                       Firestore marketing/hq/...  (admins read; only functions write)
                         ▼
Marketing tab ─► owner approves ─► marketingReviewPost: stores the JPEG, records approval
                                   fingerprint (sha256 of everything published + image hash)
                         ▼
marketingPublishDue ─► recomputes fingerprint from the stored post and image; publishes
                       through the Meta Graph API only if it matches; records the result
```

Data lives under `marketing/hq` in Firestore:

| Path | Holds |
|---|---|
| `marketing/hq` | last runs, run lock, this month's AI spend, social audience, advertising spend entered by the owner |
| `snapshots/{day}` | the measured figures and the town ranking |
| `runs/{id}` | every cycle: each agent's output, cost, time and errors |
| `posts/{id}` and `posts/{id}/history` | posts, and every version, decision, approval and publish |
| `attribution/{uid}` | first-touch UTM tags for a new account (deleted with the account) |
| `audit/{id}` | approvals, rejections, publishes, blocked publishes, settings changes (also copied to `auditLog`) |

Approved images are stored in Cloud Storage under `marketing/posts/` with a download token, which
Meta needs to fetch the image. The token is only in the approval record (admin-only).

## Permissions and privacy

- **The AI never sees personal information.** The run reads only dates, suburb, postcode, state and
  status (Firestore `select()`), and the agents get totals by town. No names, emails, phone numbers
  or street addresses.
- **Least privilege.** Browsers can't write anything under `marketing/`, admins included
  (firestore.rules); approvals go through `marketingReviewPost`, which needs the admin claim and a
  2FA session. The agents can't publish, spend, email, text, change prices, change the app or
  change policies. When they recommend one of those, it shows as **Needs your OK** and nothing
  happens automatically.
- **Approval control** (`lib/marketing/posts.js`, tested in `test/marketingService.test.js`):
  an approval names the version the owner saw; any later change (by an agent, a revision or a hand
  edit in the console) changes the fingerprint and the publisher refuses, marks the post
  "publish failed" and records why. Revisions start a new version that needs a new approval.
- **Secrets** stay in Secret Manager: `ANTHROPIC_API_KEY`, `SENDGRID_API_KEY`,
  `META_PAGE_ACCESS_TOKEN`. The Meta token is sent in a header, never in a URL, and never logged.
  `marketingStatus` reports only whether things are connected.
- **Law.** The shared brief tells every agent: no invented figures, truthful public content
  (Australian Consumer Law), no singling out individuals (privacy), email/SMS only with consent and
  owner approval (Spam Act 2003), official APIs only, no copying or knocking competitors.
- **Prompt injection.** Suburb names typed by the public reach the agents only inside
  `<business_data>`, which they're told is data. Whatever an agent writes is checked in code before
  it's saved: platform, time window, caption length, hashtags, and links limited to the site's own
  pages (`LINK_PATTERNS`).

## Setting it up (owner)

Everything is off until switched on. Production deploys are run by the owner.

1. **Review and merge** the pull request. It changes the Privacy page (what's recorded about
   sign-up links, and Anthropic's use), which is a customer-facing policy change: check the wording.
2. **Create the Meta secret on both projects** (needed before any functions deploy, or the deploy
   fails). Until Facebook is connected:
   ```
   npx firebase-tools functions:secrets:set META_PAGE_ACCESS_TOKEN --project urbangaragesale-staging
   npx firebase-tools functions:secrets:set META_PAGE_ACCESS_TOKEN --project urbangaragesale
   ```
   and enter `not-configured`.
3. **Copy the new settings** from `web-app/functions/.env.example` (the `MARKETING_` and `META_` lines)
   into each project's `web-app/functions/.env`. Leave `MARKETING_SCHEDULE=off` and
   `MARKETING_PUBLISH_ENABLED=false` for now.
4. **Deploy in this order:** rules, then functions, then the website.
5. **Try it on staging:** Admin > Marketing > **Run daily now** (about US$0.30). Check the Reports,
   Plan and Approvals tabs. Approve and reject a post to see the controls (nothing is published
   while publishing is off). Optional offline check of the agents' writing, which costs API money
   but touches no database: `cd web-app/functions && ANTHROPIC_API_KEY=... node scripts/marketing-dry-run.js weekly`.
6. **Switch the schedule on** (`MARKETING_SCHEDULE=on`, redeploy the functions). From then on the team
   works every morning and emails admin@ when posts are waiting.
7. **Connect Facebook and Instagram** when ready (below), then `MARKETING_PUBLISH_ENABLED=true` and
   redeploy the functions.

### Connecting Facebook and Instagram (Meta Graph API)

You'll need:
- a Facebook Page for Urban Garage Sales and an Instagram **professional** account linked to it;
- a Meta Business account (business.facebook.com) and a Meta developer app (developers.facebook.com),
  type Business;
- these permissions: `pages_manage_posts`, `pages_read_engagement`, `pages_show_list`,
  `instagram_basic`, `instagram_content_publish`, `instagram_manage_insights`, `read_insights`.
  Posting to your own Page with your own app usually works in development mode; Meta's App Review
  and business verification may be needed for advanced access;
- a **long-lived Page access token** (Graph API Explorer: user token with those permissions, then
  exchange it for a long-lived token and read the Page's token from `/me/accounts`).

Then:
```
npx firebase-tools functions:secrets:set META_PAGE_ACCESS_TOKEN --project urbangaragesale   (paste the Page token)
```
and in `web-app/functions/.env`: `META_PAGE_ID=<page id>`, `META_IG_USER_ID=<instagram business account id>`
(from `/<page id>?fields=instagram_business_account`). Redeploy the functions. The Marketing tab's
badges show Facebook and Instagram as on.

**Not automated (yet):**
- **Pinterest:** posts are approved in the tab, then downloaded and posted by hand ("I've posted
  it"). Its API needs a Pinterest business account and app approval; ask Claude to wire it in.
- **TikTok and YouTube:** both need finished video, which the agents can't make. They write video
  ideas (hook, script, shot list) for you to film. TikTok's Content Posting API also needs an
  audited app. YouTube's Data API can upload once there is video.
- **Website visits, searches, listing views, returning users:** not measured. The site has Vercel
  Analytics, which has no API the agents can read. Adding Google Analytics 4 (free) plus its Data
  API would fill this in: create a GA4 property and give the functions' service account Viewer
  access, then ask Claude to connect it. The reports say these figures aren't measured rather than
  guessing them.

## Costs

The Claude figures are estimates from the prompt sizes, not yet measured against the real API.
The first runs record their exact cost (Reports > What ran); update this table from them.

| What | Cost |
|---|---|
| Claude (Opus 5.5, US$4 / US$20 per million tokens in/out) | daily ≈ US$0.30, weekly ≈ US$1, monthly ≈ US$2, so **≈ US$15 a month** with the schedule on. Each run records its exact cost; the tab shows the month's total |
| Claude web search (monthly research) | US$10 per 1,000 searches, at most 8 a month (US$0.08) |
| Budget cap | `MARKETING_MONTHLY_BUDGET_USD` (default 25): runs stop for the month once reached |
| Firestore | one read per user, listing and payment per run, so about 3 cents a day at 10,000 users each |
| Cloud Scheduler | 4 more jobs at US$0.10 each a month (the free 3 per account are already used by the existing scheduled functions) |
| Meta Graph API, Storage for images | free / negligible |

`MARKETING_MODEL=claude-sonnet-5-5` halves the Claude cost; check the reports still read well first.

## Running it

- **Errors:** a failed agent is recorded in the run (Reports > What ran) and the rest carry on. Runs
  with failures, failed publishes and blocked publishes log errors, which Error Reporting emails to
  the alerts channel. A failed publish also emails admin@.
- **Withdraw an approval** before it goes out: Request changes or Reject on the approved post.
- **Stop everything:** `MARKETING_SCHEDULE=off` and `MARKETING_PUBLISH_ENABLED=false` in
  `web-app/functions/.env`, then redeploy the functions. Data is kept.
- **Remove a published post:** delete it on Facebook/Instagram; the tab keeps the record.
- **Roll back the feature:** revert the merge commit; redeploy rules, functions and website. Then
  delete the functions `marketingDailyRun`, `marketingWeeklyRun`, `marketingMonthlyRun`,
  `marketingPublishDue`, `marketingRunNow`, `marketingReviewPost`, `marketingSaveSettings`,
  `marketingStatus` and `marketingRecordSignup` (`npx firebase-tools functions:delete <name>`), since
  a deploy doesn't remove them by itself.
- **Test data:** `MARKETING_EXCLUDED_SELLERS` leaves sellers' listings and profiles out of the figures
  (default: the 50 seeded `test-seed-listings`).

## Tests

```
cd web-app/functions && npm test        # metrics, regions, posts, agents, whole-team runs, approval/publish control, Meta, request shape
cd web-app && npx jest                  # sign-up tracking, Marketing tab figures, report rendering
cd tests/rules && npm test              # marketing/ is admin-read-only, no browser writes (needs Java)
```

## Files

- `web-app/functions/lib/marketing/`: `agents.js` (roles, rules, answer shapes, cost), `orchestrator.js`
  (one cycle), `metrics.js`, `regions.js`, `posts.js` (validation, fingerprint, approval rules),
  `meta.js` (Facebook/Instagram), `report.js` (emails, sign-up tags), `service.js` (Firestore, Storage,
  Claude, approvals, publisher)
- `web-app/functions/index.js`: the `marketing*` functions
- `web-app/functions/scripts/marketing-dry-run.js`: offline agent test with made-up data
- `web-app/src/pages/admin/marketing/`: the Marketing tab; `postGraphic.js` draws post images
- `web-app/src/lib/signupSource.js`: first-touch UTM tags, sent once after sign-up
