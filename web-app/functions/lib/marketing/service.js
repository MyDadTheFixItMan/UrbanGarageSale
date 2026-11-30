// The marketing department's Firebase side: where its records live, how the agents call Claude,
// the owner's approvals and the publisher. index.js wraps these in Cloud Functions.
//
// Everything is under marketing/hq in Firestore. firestore.rules lets admins (2FA session) read it
// and nobody write it from a browser; all writes are made here with the Admin SDK.
//   marketing/hq                      status: last runs, running lock, monthly AI spend, audience
//   marketing/hq/snapshots/{day}      measured figures and the town ranking for that day
//   marketing/hq/runs/{id}            each cycle: every agent's output, cost and errors
//   marketing/hq/posts/{id}           social posts; posts/{id}/history/{id} every version and decision
//   marketing/hq/attribution/{uid}    first-touch UTM tags of an account (deleted with the account)
//   marketing/hq/audit/{id}           approvals, rejections, publishes, settings changes
const crypto = require('node:crypto');
const orchestrator = require('./orchestrator');
const posts = require('./posts');
const report = require('./report');
const { metaClient } = require('./meta');
const metrics = require('./metrics');
const launchPlan = require('./launchPlan');
const { SPEND_SOURCES } = require('./orchestrator');

const RUN_LOCK_MS = 35 * 60 * 1000;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const POST_STATS_DAYS = 30;
const MAX_STORED_TOWNS = 500;

// Firestore refuses undefined values; AI answers and computed figures are plain JSON, so a JSON
// round trip drops them (Dates become ISO strings, which is how the figures store dates anyway).
const firestoreSafe = (value) => JSON.parse(JSON.stringify(value));

function settingsFromEnv(env = process.env) {
    return {
        schedule: env.MARKETING_SCHEDULE === 'on',
        publishEnabled: env.MARKETING_PUBLISH_ENABLED === 'true',
        model: env.MARKETING_MODEL || 'claude-opus-5-5',
        budgetUsd: Number(env.MARKETING_MONTHLY_BUDGET_USD) > 0 ? Number(env.MARKETING_MONTHLY_BUDGET_USD) : 25,
        excludedSellerIds: String(env.MARKETING_EXCLUDED_SELLERS ?? 'test-seed-listings').split(',').map((s) => s.trim()).filter(Boolean),
        metaPageId: env.META_PAGE_ID || '',
        metaIgUserId: env.META_IG_USER_ID || '',
        metaGraphVersion: env.META_GRAPH_VERSION || undefined,
        launchDate: /^\d{4}-\d{2}-\d{2}$/.test(env.MARKETING_LAUNCH_DATE || '') ? env.MARKETING_LAUNCH_DATE : launchPlan.LAUNCH_DATE,
    };
}

const configured = (secret) => Boolean(secret) && secret !== 'not-configured';
const monthKey = (date) => metrics.melbourneDay(date).slice(0, 7);
const toDate = (value) => (value?.toDate ? value.toDate() : value instanceof Date ? value : typeof value === 'string' && value ? new Date(value) : null);

// One agent's request to Claude, shared by the Cloud Functions and scripts/marketing-dry-run.js.
// Returns { message, usage } with usage summed over any continued turns.
function makeAsk(getClient, model) {
    return async function ask({ system, task, schema, effort, webSearch }) {
        if (!configured(process.env.ANTHROPIC_API_KEY)) throw new Error('no Claude API key (ANTHROPIC_API_KEY)');
        const params = {
            model,
            max_tokens: 32000,
            // The company brief and the business data are the same for every agent in a run, so
            // they are cached after the first call.
            system: system.map((text, i) => ({ type: 'text', text, ...(i === system.length - 1 ? { cache_control: { type: 'ephemeral' } } : {}) })),
            messages: [{ role: 'user', content: task }],
            output_config: { effort, ...(schema ? { format: { type: 'json_schema', schema } } : {}) },
            // If a safety classifier declines, the same request is retried on a fallback model.
            betas: ['server-side-fallback-2026-07-01'],
            fallbacks: 'default',
            ...(webSearch ? { tools: [{ type: 'web_search_20260209', name: 'web_search', max_uses: 8, user_location: { type: 'approximate', country: 'AU' } }] } : {}),
        };
        const usage = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, server_tool_use: { web_search_requests: 0 } };
        let message;
        // Web search can pause a long turn; carry on from where it stopped, up to three times.
        for (let turn = 0; turn < 4; turn++) {
            message = await getClient().beta.messages.stream(params).finalMessage();
            const u = message.usage || {};
            usage.input_tokens += u.input_tokens || 0;
            usage.output_tokens += u.output_tokens || 0;
            usage.cache_creation_input_tokens += u.cache_creation_input_tokens || 0;
            usage.cache_read_input_tokens += u.cache_read_input_tokens || 0;
            usage.server_tool_use.web_search_requests += u.server_tool_use?.web_search_requests || 0;
            if (message.stop_reason !== 'pause_turn') break;
            params.messages = [...params.messages, { role: 'assistant', content: message.content }];
        }
        return { message, usage };
    };
}

/**
 * @param {{ db: any, FieldValue: any, Timestamp: any, bucket: () => any, logger: any,
 *           getAnthropic: () => any, sendEmail: (m: any) => Promise<boolean>,
 *           audit: (action: string, actor: string, details: any) => Promise<void>,
 *           appUrl: string, adminEmail: string, env?: any }} ctx
 */
function createMarketing(ctx) {
    const { db, FieldValue, Timestamp, logger } = ctx;
    const hq = db.collection('marketing').doc('hq');
    const postsCol = hq.collection('posts');
    const settings = settingsFromEnv(ctx.env);

    const meta = () => metaClient({
        token: configured(process.env.META_PAGE_ACCESS_TOKEN) ? process.env.META_PAGE_ACCESS_TOKEN : '',
        pageId: settings.metaPageId,
        igUserId: settings.metaIgUserId,
        version: settings.metaGraphVersion,
    });

    async function log(action, actor, details) {
        await hq.collection('audit').add({ action, actor, details, at: FieldValue.serverTimestamp() });
        await ctx.audit(`marketing_${action}`, actor, details).catch(() => {});
    }

    // ---------- Claude ----------
    const ask = makeAsk(ctx.getAnthropic, settings.model);

    // ---------- Data for the agents (no names, emails, phones or street addresses) ----------
    async function loadData() {
        const [users, listings, payments, signups, favourites] = await Promise.all([
            db.collection('users').select('created_date', 'suburb', 'postcode', 'state').get(),
            db.collection('garageSales').select('user_id', 'created_at', 'status', 'payment_status', 'suburb', 'postcode', 'state', 'start_date', 'end_date', 'sale_type').get(),
            db.collection('payments').select('amount', 'status', 'created_at').get(),
            hq.collection('attribution').get(),
            db.collection('savedListings').select('user_id', 'created_at').get(),
        ]);
        return {
            users: users.docs.map((d) => ({ id: d.id, created: toDate(d.get('created_date')) || d.createTime?.toDate() || null, suburb: d.get('suburb'), postcode: d.get('postcode'), state: d.get('state') })),
            listings: listings.docs.map((d) => ({ id: d.id, ...d.data(), created: toDate(d.get('created_at')) || d.createTime?.toDate() || null })),
            payments: payments.docs.map((d) => ({ amount: d.get('amount'), status: d.get('status'), created: toDate(d.get('created_at')) })),
            signups: signups.docs.map((d) => ({ id: d.id, ...d.data(), created: toDate(d.get('created_at')) })),
            favourites: favourites.docs.map((d) => ({ user_id: d.get('user_id'), created: toDate(d.get('created_at')) || d.createTime?.toDate() || null })),
        };
    }

    const slimPost = (id, p) => ({
        id,
        status: p.status,
        platform: p.platform,
        scheduled_local: p.scheduled_local,
        scheduled_at: toDate(p.scheduled_for)?.toISOString() ?? null,
        campaign: p.campaign,
        audience: p.audience,
        target_area: p.target_area,
        headline: p.graphic?.headline,
    });

    async function loadMemory(data) {
        const [state, open, reviewed, published, recentRuns, weekAgo] = await Promise.all([
            hq.get(),
            postsCol.where('status', 'in', [posts.STATUS.PENDING, posts.STATUS.APPROVED, posts.STATUS.CHANGES_REQUESTED]).limit(60).get(),
            postsCol.orderBy('reviewed_at', 'desc').limit(20).get(),
            postsCol.where('status', '==', posts.STATUS.PUBLISHED).limit(40).get(),
            hq.collection('runs').orderBy('at', 'desc').limit(1).get(),
            hq.collection('snapshots').doc(metrics.melbourneDay(new Date(Date.now() - 7 * metrics.DAY_MS))).get(),
        ]);
        // Registrations and sellers traced to each published post through its link's utm_content.
        const sellers = new Set(data.listings.filter((l) => metrics.SUBMITTED_STATUSES.includes(l.status)).map((l) => l.user_id));
        const fromPost = (id) => {
            const signups = data.signups.filter((s) => s.content === id);
            return { registrations: signups.length, sellers: signups.filter((s) => sellers.has(s.id)).length };
        };
        const s = state.data() || {};
        const prev = weekAgo.exists ? weekAgo.data().snapshot : null;
        return {
            posts: open.docs.map((d) => slimPost(d.id, d.data())),
            postsToRevise: open.docs.filter((d) => d.get('status') === posts.STATUS.CHANGES_REQUESTED).map((d) => {
                const p = d.data();
                return {
                    post_id: d.id,
                    owner_notes: p.last_decision?.notes || '',
                    platform: p.platform, scheduled_for: p.scheduled_local, campaign: p.campaign, caption: p.caption, hashtags: p.hashtags,
                    link_path: p.link_path, graphic: p.graphic, objective: p.objective, audience: p.audience, target_area: p.target_area,
                    expected_outcome: p.expected_outcome, rationale: p.rationale,
                };
            }),
            ownerFeedback: reviewed.docs.filter((d) => d.get('last_decision')).map((d) => {
                const p = d.data();
                return { decision: p.last_decision.action, notes: p.last_decision.notes || '', platform: p.platform, headline: p.graphic?.headline, caption: String(p.caption || '').slice(0, 200), target_area: p.target_area, audience: p.audience };
            }),
            publishedPerformance: published.docs
                .map((d) => ({ id: d.id, ...d.data() }))
                .sort((a, b) => (toDate(b.published?.at)?.getTime() || 0) - (toDate(a.published?.at)?.getTime() || 0))
                .slice(0, 20)
                .map((p) => ({ platform: p.platform, campaign: p.campaign, audience: p.audience, target_area: p.target_area, headline: p.graphic?.headline, published: p.scheduled_local, stats: p.stats || null, measured: fromPost(p.id) })),
            lastPriorities: recentRuns.docs[0]?.get('priorities')?.map((r) => r.title) || [],
            previousSnapshot: prev ? { day: prev.day, users: prev.users?.total, sellers: prev.sellers?.total, listingsSubmitted: prev.listings?.submitted, live: prev.listings?.live } : null,
            socialAudience: s.audience || null,
            settings: s.settings || {},
            adSpend: s.adSpend?.month === monthKey(new Date()) ? s.adSpend : null,
        };
    }

    // ---------- Saving a run ----------
    function store(runRef) {
        return {
            newPostId: () => postsCol.doc().id,
            async saveSnapshot(snapshot, ranking) {
                // The town table is kept as the ranking (same figures plus the classification),
                // capped so the document stays well under Firestore's 1 MB limit.
                const figures = { ...snapshot };
                delete figures.towns;
                await hq.collection('snapshots').doc(snapshot.day).set({ snapshot: firestoreSafe(figures), ranking: firestoreSafe(ranking.slice(0, MAX_STORED_TOWNS)), at: FieldValue.serverTimestamp() });
            },
            async savePosts(list) {
                const batch = db.batch();
                for (const { id, ...post } of list) {
                    const doc = {
                        ...post,
                        scheduled_for: Timestamp.fromDate(post.scheduled_for),
                        status: posts.STATUS.PENDING,
                        version: 1,
                        approval: null,
                        run_id: runRef.id,
                        created_at: FieldValue.serverTimestamp(),
                    };
                    batch.set(postsCol.doc(id), doc);
                    batch.set(postsCol.doc(id).collection('history').doc(), { type: 'created', version: 1, by: 'ai', run_id: runRef.id, content: contentOf(doc), at: FieldValue.serverTimestamp() });
                }
                await batch.commit();
            },
            async revisePost(id, post, whatChanged) {
                const ref = postsCol.doc(id);
                await db.runTransaction(async (tx) => {
                    const snap = await tx.get(ref);
                    if (!snap.exists || snap.get('status') !== posts.STATUS.CHANGES_REQUESTED) return;
                    const version = (snap.get('version') || 1) + 1;
                    const update = { ...post, scheduled_for: Timestamp.fromDate(post.scheduled_for), status: posts.STATUS.PENDING, version, approval: null, revision_note: whatChanged, revised_at: FieldValue.serverTimestamp() };
                    tx.update(ref, update);
                    tx.set(ref.collection('history').doc(), { type: 'revision', version, by: 'ai', run_id: runRef.id, what_changed: whatChanged, content: contentOf(update), at: FieldValue.serverTimestamp() });
                });
            },
            async saveRun(run) {
                await runRef.set({ ...firestoreSafe({ ...run, at: undefined }), at: Timestamp.fromDate(run.at), finished_at: FieldValue.serverTimestamp() });
            },
        };
    }

    // The fields that make up what the owner sees and approves.
    function contentOf(p) {
        return { platform: p.platform, scheduled_local: p.scheduled_local, caption: p.caption, hashtags: p.hashtags, link_url: p.link_url, graphic: p.graphic };
    }

    // Claims the run lock, so two cycles never run at once (a schedule and a "Run now").
    async function claimRun(cadence, actor) {
        return db.runTransaction(async (tx) => {
            const snap = await tx.get(hq);
            const running = snap.get('running');
            if (running && Date.now() - toDate(running.since).getTime() < RUN_LOCK_MS) return false;
            tx.set(hq, { running: { cadence, actor, since: Timestamp.now() } }, { merge: true });
            return true;
        });
    }

    async function runCycle(cadence, actor = 'schedule') {
        if (!(await claimRun(cadence, actor))) return { skipped: 'another run is in progress' };
        const runRef = hq.collection('runs').doc();
        try {
            await collectSocialStats().catch((error) => logger.warn(`Social stats not collected: ${error.message}`));
            const state = (await hq.get()).data() || {};
            const month = monthKey(new Date());
            const spent = state.spend?.month === month ? state.spend.usd : 0;
            const run = await orchestrator.runCycle(cadence, {
                siteUrl: ctx.appUrl,
                model: settings.model,
                excludedSellerIds: settings.excludedSellerIds,
                launchDate: settings.launchDate,
                budgetUsd: settings.budgetUsd,
                spentThisMonthUsd: spent,
                loadData,
                loadMemory,
                ask,
                store: store(runRef),
            });
            await hq.set({
                running: FieldValue.delete(),
                spend: { month, usd: Math.round((spent + run.costUsd) * 10000) / 10000 },
                last_runs: { [cadence]: { at: FieldValue.serverTimestamp(), ok: run.ok, run_id: runRef.id, cost_usd: run.costUsd, actor } },
            }, { merge: true });
            await emailOwner(cadence, run).catch((error) => logger.error(`Marketing report email failed: ${error.message}`));
            if (!run.ok) logger.error(`Marketing ${cadence} run ${runRef.id} had failures: ${run.steps.filter((s) => !s.ok).map((s) => `${s.agent}: ${s.error}`).join('; ')}`);
            return { runId: runRef.id, ok: run.ok, costUsd: run.costUsd, posts: run.postIds.length };
        } catch (error) {
            await hq.set({ running: FieldValue.delete(), last_error: { at: FieldValue.serverTimestamp(), cadence, message: String(error.message).slice(0, 500) } }, { merge: true });
            throw error;
        }
    }

    async function emailOwner(cadence, run) {
        const waiting = (await postsCol.where('status', '==', posts.STATUS.PENDING).count().get()).data().count;
        // Daily notes only go out when there is something to approve; weekly and monthly always.
        if (cadence === 'daily' && waiting === 0) return;
        const email = report.reportEmail({ cadence, run, waitingPosts: waiting, adminUrl: `${ctx.appUrl}/AdminDashboard?tab=marketing`, siteUrl: ctx.appUrl });
        await ctx.sendEmail({ to: ctx.adminEmail, ...email });
    }

    // ---------- The owner's decisions ----------
    async function reviewPost({ uid, email }, data) {
        const action = data?.action;
        const postId = typeof data?.postId === 'string' ? data.postId : '';
        const notes = typeof data?.notes === 'string' ? data.notes.trim().slice(0, 2000) : '';
        if (!/^[A-Za-z0-9]{10,40}$/.test(postId)) return { error: 'invalid-argument', message: 'Invalid post' };
        if (action === 'request_changes' && !notes) return { error: 'invalid-argument', message: 'Say what to change' };
        const ref = postsCol.doc(postId);

        // For an approval, store the exact image the owner looked at first. Its hash becomes part
        // of the approval, so a different image can never go out under it.
        let image = null;
        if (action === 'approve') {
            const bytes = typeof data?.imageBase64 === 'string' ? Buffer.from(data.imageBase64, 'base64') : null;
            if (!bytes || bytes.length < 1000 || bytes.length > MAX_IMAGE_BYTES || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
                return { error: 'invalid-argument', message: 'The post image is missing or not a JPEG' };
            }
            const current = await ref.get();
            const problem = posts.reviewProblem(current.data(), action, data.version);
            if (problem) return { error: 'failed-precondition', message: problem };
            const token = crypto.randomUUID();
            const path = `marketing/posts/${postId}/v${data.version}-${token.slice(0, 8)}.jpg`;
            await ctx.bucket().file(path).save(bytes, { contentType: 'image/jpeg', resumable: false, metadata: { metadata: { firebaseStorageDownloadTokens: token } } });
            image = { path, token, sha256: posts.sha256(bytes) };
        }

        const result = await db.runTransaction(async (tx) => {
            const snap = await tx.get(ref);
            const post = snap.data();
            const problem = posts.reviewProblem(post, action, data?.version);
            if (problem) return { error: 'failed-precondition', message: problem };
            if (action === 'mark_posted' && post.auto_publish) return { error: 'failed-precondition', message: 'This post is published automatically' };
            const now = Timestamp.now();
            const decision = { action, notes, by_uid: uid, by_email: email || null, at: now, version: post.version };
            const update = { status: posts.REVIEW_ACTIONS[action].to, last_decision: decision, reviewed_at: now };
            if (action === 'approve') {
                const fingerprint = posts.contentFingerprint(post, image.sha256);
                update.approval = { by_uid: uid, by_email: email || null, at: now, version: post.version, fingerprint, image_path: image.path, image_token: image.token, image_sha256: image.sha256 };
            } else if (action === 'mark_posted') {
                update.posted_manually = { by_uid: uid, at: now };
            } else {
                update.approval = null;
            }
            tx.update(ref, update);
            tx.set(ref.collection('history').doc(), { type: 'decision', ...decision, content: contentOf(post), fingerprint: update.approval?.fingerprint ?? null, image_sha256: image?.sha256 ?? null });
            return { ok: true, status: update.status };
        });
        if (result.ok) await log(`post_${action}`, uid, { postId, version: data.version, platform: (await ref.get()).get('platform') });
        else if (image) await ctx.bucket().file(image.path).delete().catch(() => {});
        return result;
    }

    // ---------- Publishing (approved posts only) ----------
    function imageUrl(path, token) {
        const bucket = ctx.bucket();
        return `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media&token=${token}`;
    }

    async function publishDue(now = new Date()) {
        if (!settings.publishEnabled) return { skipped: 'publishing is switched off (MARKETING_PUBLISH_ENABLED)' };
        const client = meta();
        const approved = await postsCol.where('status', '==', posts.STATUS.APPROVED).limit(20).get();
        const results = [];
        for (const doc of approved.docs) {
            const post = doc.data();
            if (!post.auto_publish || !client.connected[post.platform]) continue;
            // Re-check the stored image against the approved hash, then the whole fingerprint.
            let problem;
            try {
                const [bytes] = await ctx.bucket().file(post.approval?.image_path || '').download();
                problem = posts.publishProblem(post, posts.contentFingerprint(post, posts.sha256(bytes)), now);
            } catch (error) {
                problem = `approved image can't be read (${error.message})`;
            }
            if (problem === 'not due yet') continue;
            if (problem) {
                logger.error(`Marketing post ${doc.id} not published: ${problem}`);
                await doc.ref.update({ status: posts.STATUS.PUBLISH_FAILED, publish_error: `Not published: ${problem}. Approve it again to publish.`, approval: null });
                await log('post_blocked', 'publisher', { postId: doc.id, problem });
                results.push({ id: doc.id, ok: false, problem });
                continue;
            }
            // Claim it, so an overlapping run can't post it twice.
            const claimed = await db.runTransaction(async (tx) => {
                const fresh = await tx.get(doc.ref);
                if (fresh.get('status') !== posts.STATUS.APPROVED || fresh.get('version') !== post.version) return false;
                tx.update(doc.ref, { status: posts.STATUS.PUBLISHING, publishing_since: Timestamp.now() });
                return true;
            });
            if (!claimed) continue;
            try {
                const published = await client.publish(post.platform, { imageUrl: imageUrl(post.approval.image_path, post.approval.image_token), message: posts.postText(post) });
                await doc.ref.update({ status: posts.STATUS.PUBLISHED, published: { at: Timestamp.now(), platform_post_id: published.platformPostId, url: published.url, fingerprint: post.approval.fingerprint } });
                await doc.ref.collection('history').add({ type: 'published', version: post.version, at: FieldValue.serverTimestamp(), platform_post_id: published.platformPostId, fingerprint: post.approval.fingerprint });
                await log('post_published', 'publisher', { postId: doc.id, platform: post.platform, platformPostId: published.platformPostId });
                results.push({ id: doc.id, ok: true });
            } catch (error) {
                logger.error(`Marketing post ${doc.id} failed to publish: ${error.message}`);
                // Kept approved-but-failed so it isn't retried endlessly; the owner can approve it again.
                await doc.ref.update({ status: posts.STATUS.PUBLISH_FAILED, publish_error: String(error.message).slice(0, 500), approval: null });
                await log('post_publish_failed', 'publisher', { postId: doc.id, error: String(error.message).slice(0, 300) });
                await ctx.sendEmail({
                    to: ctx.adminEmail,
                    subject: `A ${post.platform} post failed to publish`,
                    html: `<p>The approved post "${String(post.graphic?.headline || '').replace(/[<>&]/g, '')}" could not be published: ${String(error.message).replace(/[<>&]/g, '')}</p><p>It is in the Marketing tab marked "publish failed".</p>`,
                }).catch(() => {});
                results.push({ id: doc.id, ok: false, problem: error.message });
            }
        }
        return { results };
    }

    // Engagement on recently published posts and follower counts, from Meta (when connected).
    async function collectSocialStats() {
        const client = meta();
        if (!client.connected.facebook && !client.connected.instagram) return;
        const since = Date.now() - POST_STATS_DAYS * metrics.DAY_MS;
        const published = await postsCol.where('status', '==', posts.STATUS.PUBLISHED).limit(60).get();
        for (const doc of published.docs) {
            const p = doc.data();
            if ((toDate(p.published?.at)?.getTime() || 0) < since || !client.connected[p.platform]) continue;
            const stats = await client.postStats(p.platform, p.published.platform_post_id).catch(() => null);
            if (stats) await doc.ref.update({ stats, stats_at: FieldValue.serverTimestamp() });
        }
        await hq.set({ audience: { ...(await client.audience()), at: FieldValue.serverTimestamp() } }, { merge: true });
    }

    // ---------- Sign-up source ----------
    async function recordSignup(uid, data) {
        const source = report.cleanSignupSource(data);
        if (!source) return { recorded: false };
        const ref = hq.collection('attribution').doc(uid);
        // First touch only: a later sign-in from another link doesn't overwrite it.
        try {
            await ref.create({ ...source, created_at: FieldValue.serverTimestamp() });
        } catch (error) {
            if (error.code !== 6) throw error; // 6 = ALREADY_EXISTS
            return { recorded: false };
        }
        return { recorded: true };
    }

    // ---------- Settings the owner enters ----------
    // The launch brief's blanks (target suburbs, advertising budget and weekly cap, platforms the
    // team drafts for) and this month's advertising spend per channel. Any of them may be sent.
    async function saveSettings(uid, data) {
        const update = {};
        const money = (value) => {
            if (value === null || value === '') return null;
            const n = Number(value);
            return Number.isFinite(n) && n >= 0 && n <= 1000000 ? Math.round(n * 100) / 100 : undefined;
        };
        if (data?.targetSuburbs !== undefined) {
            const list = Array.isArray(data.targetSuburbs) ? data.targetSuburbs : [];
            const suburbs = [...new Set(list.map(launchPlan.normaliseSuburb))];
            if (list.length > 10 || suburbs.includes(null)) return { error: 'invalid-argument', message: 'Enter up to 10 suburbs as "Suburb, STATE", e.g. "Brunswick, VIC"' };
            update['settings.targetSuburbs'] = suburbs;
        }
        for (const field of ['adBudgetTotalAud', 'adWeeklyCapAud']) {
            if (data?.[field] === undefined) continue;
            const value = money(data[field]);
            if (value === undefined) return { error: 'invalid-argument', message: 'Enter amounts in dollars' };
            update[`settings.${field}`] = value;
        }
        if (data?.platforms !== undefined) {
            const list = Array.isArray(data.platforms) ? data.platforms : [];
            if (!list.length || list.some((pl) => !posts.PLATFORMS.includes(pl))) return { error: 'invalid-argument', message: 'Choose at least one platform' };
            update['settings.platforms'] = [...new Set(list)];
        }
        if (data?.adSpendBySource !== undefined) {
            const bySource = {};
            for (const src of SPEND_SOURCES) {
                const value = money(data.adSpendBySource?.[src] ?? null);
                if (value === undefined) return { error: 'invalid-argument', message: 'Enter amounts in dollars' };
                if (value) bySource[src] = value;
            }
            update.adSpend = { month: monthKey(new Date()), bySource, by_uid: uid, at: FieldValue.serverTimestamp() };
        }
        if (!Object.keys(update).length) return { error: 'invalid-argument', message: 'Nothing to save' };
        // Dotted keys update one setting without wiping the others.
        const state = await hq.get();
        if (state.exists) await hq.update(update);
        else await hq.set(Object.entries(update).reduce((doc, [key, value]) => {
            const [top, sub] = key.split('.');
            if (sub) doc[top] = { ...(doc[top] || {}), [sub]: value };
            else doc[top] = value;
            return doc;
        }, {}));
        const logged = { ...update };
        if (logged.adSpend) logged.adSpend = logged.adSpend.bySource;
        await log('settings', uid, logged);
        return { ok: true };
    }

    // What the dashboard shows about switches and connections (never secret values).
    function status() {
        const client = meta();
        return {
            schedule: settings.schedule,
            publishEnabled: settings.publishEnabled,
            model: settings.model,
            budgetUsd: settings.budgetUsd,
            claudeConfigured: configured(process.env.ANTHROPIC_API_KEY),
            facebookConnected: client.connected.facebook,
            instagramConnected: client.connected.instagram,
            excludedSellers: settings.excludedSellerIds.length,
            launchDate: settings.launchDate,
        };
    }

    return { settings, runCycle, reviewPost, publishDue, recordSignup, saveSettings, status, deleteAttribution: (uid) => hq.collection('attribution').doc(uid).delete() };
}

module.exports = { createMarketing, settingsFromEnv, makeAsk };
