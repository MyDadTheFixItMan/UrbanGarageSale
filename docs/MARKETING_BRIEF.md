# Urban Garage Sales: launch marketing brief

The owner's brief to the AI marketing team (received 30 November 2026). The team's prompts follow
it (`web-app/functions/lib/marketing/agents.js` and `launchPlan.js`). If you change the brief,
change those too.

## Where each part of the brief lives

| Brief | In the system |
|---|---|
| Launch date, phases, goals (sections 1, 7) | `launchPlan.js`. Every run tells the agents the current phase, its goal and its tasks. The header of the Marketing tab shows the phase and the days to launch. `MARKETING_LAUNCH_DATE` moves the whole plan |
| Product features (2) | The shared brief in `agents.js` |
| Approvals before anything goes public or costs money (3.1) | Social posts: Admin > Marketing > Approvals (approve / reject / request changes; nothing publishes without it). Everything else the team makes is a draft or a recommendation marked **Needs your OK**: it never sends, spends or deploys. This replaces the `/marketing/approvals/` folder |
| Sellers before buyers, go deep not wide, 15 live sales (3.2, 3.3, 9) | Target suburbs are set under Settings & log. The Launch tab shows live sales per target suburb on the coming weekend and on a typical recent weekend, against 15. Agents are told whether "sellers first" still applies |
| UTM convention (6) | Post links use `utm_source=<platform>&utm_medium=organic&utm_campaign=<phase>-<theme>&utm_content=<post id>`. Printed signs and the Instagram flyer use `utm_source=poster/flyer&utm_medium=poster&utm_campaign=seller-qr`. Shared links use `utm_medium=referral&utm_campaign=listing-share`. The weekly email uses `utm_source=weekly_email&utm_medium=email&utm_campaign=retention-weekly`. **Download links log (CSV)** under Settings & log replaces `/marketing/links.csv` |
| Laws and platform rules (3.5, 10) | The shared rules in `agents.js`: Spam Act, privacy, no automated Facebook group posts or DMs (group posts are drafts for the owner to post), truthful ads |
| Budget, weekly cap, spend split (3.6) | Settings & log: total budget, weekly cap, and spend per channel this month. The team only drafts campaigns, so it can never go over the cap; it is told the cap and the 20/80 split |
| Team roles (4) | Coordinator = Marketing Director. Content & Social = Social Media + Creative. Seller Recruitment = Seller Onboarding. Ads + Email & Retention = User Acquisition. Analytics + Web & SEO = Data Analytics. Regional Growth tracks the target suburbs. Competitor Research is extra |
| Drafts (Facebook group posts, flyers, outreach scripts, emails, ad campaigns, page copy, Google Business Profile, app store copy) | The **Drafts** tab, with copy buttons. Video ads come with a ready-to-paste Google Veo prompt, length and sizes |
| Weekly report (9) | The Monday 7am weekly run, emailed to admin@ and kept in the Reports tab, with the brief's sections. This replaces `/marketing/reports/` |
| Measures (9) | Measured: sign-ups by source, live sales per suburb per weekend, seller activation (listed a sale), buyer activation (saved a sale), retention cohorts (saved or listed in weeks 1/2/4/8/12), cost per new user by channel (from the spend you enter). Estimated: value per user and per seller, from listing fees. **Not measured until GA4 and the Meta Pixel are installed:** visits, waitlist sign-ups, directions opened, posters printed, people who only browse |

## Still to build, once the owner decides (see the to-do list)

- Foundations (5): GA4 and the Meta Pixel with the brief's events, a cookie/tracking notice, Meta Custom and Lookalike audiences, and the "Get notified at launch" waitlist page synced to SendGrid with consent. The waitlist needs part of the site to be public while the pre-launch lockdown is on.
- Email automations (7, Phase 4): seller reminders, activation nudge, win-back and referral emails. The Friday "sales near you" email already exists.
- Google Business Profile and app store listings: the team drafts the copy; the owner sets them up.

---

## The brief (as given)

### 1. Mission
Launch Urban Garage Sales (www.urbangaragesales.com.au) on **Monday 1 February 2027** with a full map of real garage sales on day one, and a steady flow of buyers who come back every weekend. Every task serves one of four goals: **collect pre-launch signups, recruit sellers, convert buyers, retain users.**

### 2. About the product
A central place to list and find local garage sales (current sales only). Features to promote: favourites, send address to maps, printable posters and sale tags, tap-and-go payments (Stripe), and a record of cash and card sales. Video ads made in Google Veo. Market: Australia, starting in Melbourne; Australian English.

### 3. Golden rules
1. A human approves before anything goes public or costs money.
2. Sellers before buyers, until the target suburbs have enough listings.
3. Go deep, not wide: 2-3 target suburbs first; expand only when a suburb has at least 15 live sales on a typical weekend.
4. Track everything with UTM tags; every report states where users came from.
5. Follow the law and platform rules: Spam Act 2003 (opt-in, identified sender, unsubscribe), Privacy Act (privacy policy covering the Meta Pixel and GA4, tracking notice), never automate Facebook group posts or DMs, truthful ads (no fake reviews, listings or user counts).
6. Budget: about 20% before launch (mostly sellers), 80% from launch week (mostly buyers); never exceed the weekly cap.

### 4. Team roles
Coordinator; Web & SEO; Content & Social; Seller Recruitment; Ads (Paid Acquisition); Email & Retention; Analytics.

### 5. Foundations (by 14 December 2026)
Meta Pixel and GA4; events `waitlist_signup`, `sign_up`, `sale_listed`, `sale_favourited`, `directions_opened`, `poster_printed`, `payment_taken`; Meta Custom and Lookalike audiences; "Get notified at launch" waitlist page (selling / buying) saved to Firestore and synced to SendGrid with consent; privacy policy and tracking notice; keyword and SEO pass; suburb landing pages; Google Business Profile draft; app store (ASO) assets if an app is planned.

### 6. Link tracking
`?utm_source=<platform>&utm_medium=<organic|paid|email|poster|referral>&utm_campaign=<phase>-<theme>&utm_content=<variant>`, logged in a links file.

### 7. Timeline
- **Phase 1, soft teasers (30 Nov to 20 Dec 2026):** waitlist sign-ups; 3-4 posts a week; welcome email; seller outreach plan; Veo scripts (15 s / 30 s, sellers and buyers).
- **Holiday lull (21 Dec 2026 to 3 Jan 2027):** light posts, all approved before 20 Dec; "Decluttering after Christmas? List your sale free at launch."
- **Phase 2, seller recruitment (4 to 17 Jan 2027):** "List free at launch"; group post drafts, QR flyers, outreach scripts; small Meta seller campaigns; pre-listing for 1 Feb onwards; QR codes on posters and tags; "Book your launch-weekend sale" email.
- **Phase 3, build the buzz (18 to 31 Jan 2027):** daily countdown; feature demos; true counts only; final Veo ads in all sizes by 28 Jan; launch-day emails; buyer campaigns and retargeting scheduled for 1 Feb.
- **Phase 4, launch and grow (from 1 Feb 2027):** buyer campaigns weighted to Thursday and Friday; daily spend checks; Friday "sales near you" email, seller reminders, activation nudge, win-back, referral prompt; weekly "best sales" posts per suburb (with permission); open new suburbs only at the threshold.

### 8. Onboarding
First win in under 60 seconds; ask for location early; track visit, sign-up, activation and where people drop off.

### 9. Measurement (every Monday)
Waitlist sign-ups by source; live sales per target suburb per weekend; activation; retention cohorts (weeks 1, 2, 4, 8, 12); CAC by channel against LTV (flag CAC > LTV); ad spend against budget; top 3 recommendations with expected impact.

### 10. Don't
Publish, send, spend or deploy without approval; automate Facebook groups or DMs; fake accounts, reviews or listings; email people who haven't opted in; claim things that aren't true yet.

### 11. Owner to fill in
Total budget and weekly cap; target launch suburbs; social accounts the team drafts for; who approves and how. (Set the first three under Admin > Marketing > Settings & log. Approvals are made by an admin with a 2FA sign-in, in the Approvals tab.)
