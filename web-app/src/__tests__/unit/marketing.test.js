/**
 * The AI marketing department's website side: first-touch sign-up tracking, the Marketing tab's
 * figures and labels, and the report renderer.
 */
const mockCall = jest.fn(async () => ({ data: { recorded: true } }));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn(() => mockCall) }));
jest.mock('@/api/firebase/app', () => ({ getFunctionsInstance: async () => ({}) }));

import { firstTouchFrom, captureFirstTouch, reportSignupSource } from '@/lib/signupSource';
import { approvalNote, groupPosts, latestPriorities, overviewTiles, spendSummary } from '@/pages/admin/marketing/marketingView';
import { markdownBlocks } from '@/pages/admin/marketing/SimpleMarkdown';
import { TEMPLATES, templateFor } from '@/pages/admin/marketing/postGraphic';

describe('first-touch sign-up source', () => {
    beforeEach(() => {
        window.localStorage.clear();
        mockCall.mockClear();
    });

    test('reads utm tags and the landing page', () => {
        expect(firstTouchFrom('https://urbangaragesales.com.au/garage-sales/vic/geelong?utm_source=facebook&utm_medium=social&utm_campaign=launch&utm_content=abc123'))
            .toEqual({ source: 'facebook', medium: 'social', campaign: 'launch', content: 'abc123', landing: '/garage-sales/vic/geelong' });
    });

    test('ignores links without tags and drops odd values', () => {
        expect(firstTouchFrom('https://urbangaragesales.com.au/')).toBeNull();
        expect(firstTouchFrom('https://x.au/?utm_source=a%20b%3Cscript%3E')).toBeNull();
        expect(firstTouchFrom('not a url')).toBeNull();
    });

    test('keeps the first visit only and sends it once per account', async () => {
        captureFirstTouch('https://x.au/?utm_source=facebook&utm_campaign=one');
        captureFirstTouch('https://x.au/?utm_source=instagram&utm_campaign=two');
        await reportSignupSource('uid1');
        await reportSignupSource('uid1');
        expect(mockCall).toHaveBeenCalledTimes(1);
        expect(mockCall).toHaveBeenCalledWith(expect.objectContaining({ source: 'facebook', campaign: 'one' }));
    });

    test('sends nothing when the person arrived without tags', async () => {
        captureFirstTouch('https://x.au/');
        await reportSignupSource('uid1');
        expect(mockCall).not.toHaveBeenCalled();
    });
});

const snapshot = {
    at: new Date('2026-11-29T00:00:00Z'),
    snapshot: {
        users: { total: 12, new30: 5, growth30Pct: null, daily: [] },
        sellers: { total: 3, userToSellerPct: 25, repeat: 1, listingsPerSeller: 1.33 },
        listings: { submitted: 4, new30: 4, growth30Pct: 100, live: 2, unfinished: 1, daily: [] },
    },
};

describe('Marketing tab figures', () => {
    test('overview tiles are measured figures, with no invented growth', () => {
        const tiles = overviewTiles(snapshot, {});
        expect(tiles.find((t) => t.label === 'Registered users')).toEqual(expect.objectContaining({ value: 12, note: expect.stringContaining('no earlier figure') }));
        expect(tiles.find((t) => t.label === 'Sales listed').note).toContain('+100%');
        expect(tiles.find((t) => t.label === 'Social audience').value).toBe('–');
        expect(overviewTiles(null, {})).toEqual([]);
    });

    test('spend counts only this month', () => {
        const now = new Date('2026-11-29T00:00:00Z');
        expect(spendSummary({ spend: { month: '2026-11', usd: 5 } }, { budgetUsd: 25 }, now)).toEqual(expect.objectContaining({ usd: 5, budget: 25, pct: 20 }));
        expect(spendSummary({ spend: { month: '2026-10', usd: 5 } }, { budgetUsd: 25 }, now).usd).toBe(0);
    });

    test('posts are grouped for the approval queue, soonest first', () => {
        const groups = groupPosts([
            { id: 'a', status: 'pending_approval', scheduled_for: new Date('2026-12-06') },
            { id: 'b', status: 'pending_approval', scheduled_for: new Date('2026-12-05') },
            { id: 'c', status: 'approved' },
            { id: 'd', status: 'published' },
            { id: 'e', status: 'rejected' },
        ]);
        expect(groups.waiting.map((p) => p.id)).toEqual(['b', 'a']);
        expect(groups.upcoming.map((p) => p.id)).toEqual(['c']);
        expect(groups.done.map((p) => p.id)).toEqual(['d', 'e']);
    });

    test('the approval card says what will happen once approved', () => {
        const future = { platform: 'facebook', auto_publish: true, scheduled_for: new Date(Date.now() + 86400000) };
        expect(approvalNote(future, { facebookConnected: false, publishEnabled: true })).toMatch(/isn't connected/);
        expect(approvalNote(future, { facebookConnected: true, publishEnabled: false })).toMatch(/switched off/);
        expect(approvalNote(future, { facebookConnected: true, publishEnabled: true })).toMatch(/published automatically/);
        expect(approvalNote({ platform: 'pinterest', auto_publish: false }, {})).toMatch(/post it yourself/);
    });

    test('recommendations are listed once each, newest run first', () => {
        const list = latestPriorities([{ cadence: 'daily', priorities: [{ title: 'Geelong sellers' }] }, { cadence: 'weekly', priorities: [{ title: 'geelong sellers' }, { title: 'Ballarat buyers' }] }]);
        expect(list.map((p) => [p.title, p.cadence])).toEqual([['Geelong sellers', 'daily'], ['Ballarat buyers', 'weekly']]);
    });
});

describe('reports and images', () => {
    test('report Markdown becomes headings, lists and paragraphs', () => {
        expect(markdownBlocks('# Week\nGood week.\n- one\n- two\n\nEnd')).toEqual([
            { type: 'h', level: 1, text: 'Week' },
            { type: 'p', text: 'Good week.' },
            { type: 'ul', items: ['one', 'two'] },
            { type: 'p', text: 'End' },
        ]);
    });

    test('every template the agents can pick has brand colours', () => {
        for (const name of ['weekend', 'declutter', 'treasure', 'seller_howto', 'town_spotlight', 'seasonal']) {
            expect(TEMPLATES[name]).toEqual(expect.objectContaining({ bg: expect.any(String), headline: expect.any(String), kicker: expect.any(String) }));
        }
        expect(templateFor({ template: 'unknown' })).toBe(TEMPLATES.weekend);
    });
});

import { recentDrafts, targetSuburbRows, linksCsv, phaseLine } from '@/pages/admin/marketing/marketingView';

describe('launch brief on the Marketing tab', () => {
    test('target suburbs are checked against 15 live sales on a typical weekend', () => {
        const snap = { snapshot: { weekends: { towns: [{ town: 'Brunswick, VIC', nextWeekend: 4, typical: 15 }] } } };
        expect(targetSuburbRows(snap, { targetSuburbs: ['Brunswick, VIC', 'Coburg, VIC'] })).toEqual([
            { suburb: 'Brunswick, VIC', nextWeekend: 4, typical: 15, ready: true },
            { suburb: 'Coburg, VIC', nextWeekend: 0, typical: 0, ready: false },
        ]);
        expect(targetSuburbRows(snap, {})).toEqual([]);
    });

    test('drafts and video ads from recent runs are listed once', () => {
        const runs = [
            { at: 2, drafts: [{ kind: 'flyer_text', title: 'Coburg flyer', body: 'b' }], videoConcepts: [{ title: 'Seller 15s', veo_prompt: 'p' }] },
            { at: 1, drafts: [{ kind: 'flyer_text', title: 'Coburg flyer', body: 'old' }, { kind: 'email_draft', title: 'Welcome', body: 'w' }] },
        ];
        const { drafts, videos } = recentDrafts(runs);
        expect(drafts.map((d) => [d.title, d.body])).toEqual([['Coburg flyer', 'b'], ['Welcome', 'w']]);
        expect(videos.map((v) => v.title)).toEqual(['Seller 15s']);
    });

    test('the links log lists every tracked link as CSV', () => {
        const csv = linksCsv([{ platform: 'facebook', campaign: 'teaser-hunt', status: 'approved', link_url: 'https://x.au/?utm_source=facebook&utm_medium=organic', created_at: new Date('2026-11-30T00:00:00Z') }]);
        const lines = csv.split('\n');
        expect(lines[0]).toBe('created,scheduled,platform,campaign,status,link');
        expect(lines[1]).toContain('teaser-hunt');
        expect(csv).toContain('utm_campaign=seller-qr');
        expect(linksCsv([{ campaign: 'a,"b"', link_url: 'u' }])).toContain('"a,""b"""');
    });

    test('the header shows the phase and the days to launch', () => {
        expect(phaseLine({ launch: { phase: { name: 'Phase 1: soft teasers' }, daysToLaunch: 63 } })).toBe('Phase 1: soft teasers · 63 days to launch');
        expect(phaseLine({ launch: { phase: { name: 'Phase 4: launch and grow' }, daysToLaunch: -3 } })).toBe('Phase 4: launch and grow · launched');
        expect(phaseLine(undefined)).toBeNull();
    });
});
