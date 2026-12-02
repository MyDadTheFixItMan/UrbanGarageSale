# Urban Garage Sales: rules for Claude and its agent team

Read this before you change anything. See `README.md` for the project layout and `docs/DEPLOYMENT.md` for deploy steps. This repo is **public**, so never put secrets, keys, IP addresses or personal details in it.

## Who decides what
- The owner approves every merge, every production deploy, every production data change and every change to cloud settings (Vercel firewall, DNS, Firebase Auth, Square, Stripe). Agents prepare the work; the owner says go.
- Only the Lead (the main Claude session) talks to the owner about merges and deploys. Helper agents (builder, reviewer, tester, security, designer) never merge, deploy or touch production.

## Before any merge, deploy or data script
Several Claude sessions work on this repo at once. Check first:
- running sessions (`ListAgents`), `git worktree list`, and open PRs (`gh pr list`)
- what is live compared with `main` (web deployment commit, Firestore rules, Cloud Functions)

Mention any overlap before going ahead.

## Working in the repo
- Do branch work in a **separate git worktree** (`git worktree add -B <branch> <path> origin/main`), not in the main folder. Other sessions switch branches there without warning. Run `git branch --show-current` before every commit.
- Don't change the git author or email. If GitHub rejects a push over the email, tell the owner.
- Never read, print or commit `.env*` files or secret values. Copy env files into a worktree only when a deploy needs them.
- Merging to `main` auto-deploys the API (Vercel project `urban-garage-sale`) to production. The website (`web-app`) and Firebase deploy only by hand.

## Pre-launch (remove this section at launch)
- The live site is hidden behind the Vercel Firewall rule "Pre-launch lockdown". Never remove or disable it without the owner's launch go-ahead. A 403 from outside is intended.
- Production has test listings at real addresses. They must be deleted before launch.

## Environments
- **Production** = real Square money and real users. Test on staging or locally first.
- **Staging**: Firebase project `urbangaragesale-staging`, branch `staging-setup` (keep it). Local site: `cd web-app && npm run dev:staging` on port **5173**. That's the only localhost port the Maps key allows. Other sessions often already run a server on 5173, 5174 or 5180, so check the port before starting one.
- Deploy order when rules change: functions → data backfill (if any) → rules → website.

## Checks (run the ones your change touches)
| Part | Command |
|---|---|
| Website | `cd web-app && npm run lint && npm run typecheck && npm test && npm run build` |
| Cloud Functions | `cd web-app/functions && npm test` |
| API | `npm test` (repo root) |
| Firestore/Storage rules | `cd tests/rules && npm test` (needs Java for the emulator) |
| Link safety | `npm run check:links` |

## Style
- Australian English in user-facing text. Keep wording plain and short.
- Phones first: check pages at 390px wide as well as desktop.
- Reuse the existing Tailwind tokens, fonts (Nunito) and shared components in `web-app/src/components`.
- Keep `firebase-admin` on version 13 for the API (14 broke it).
