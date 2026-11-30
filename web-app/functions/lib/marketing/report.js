// Small pure helpers for the marketing department: tidying the sign-up source a browser sends, and
// the owner's emails (posts waiting, cycle reports). Unit tested in functions/test/marketingReport.test.js.
const { escapeHtml, emailLayout, emailParagraph, emailList, EMAIL_ADMIN_NOTE } = require('../helpers');

const TAG = /^[A-Za-z0-9_.\-]{1,60}$/;

// The first-touch UTM tags a new account's browser saw, as sent to marketingRecordSignup. Anything
// that doesn't look like a tag is dropped, so the record can't carry personal details or HTML.
function cleanSignupSource(data) {
    const tag = (value) => (typeof value === 'string' && TAG.test(value.trim()) ? value.trim() : null);
    const landing = typeof data?.landing === 'string' && /^\/[A-Za-z0-9/_\-]{0,99}$/.test(data.landing) ? data.landing : null;
    const out = {
        source: tag(data?.source),
        medium: tag(data?.medium),
        campaign: tag(data?.campaign),
        content: tag(data?.content),
        landing,
    };
    return out.source || out.campaign || out.landing ? out : null;
}

const inline = (text) => escapeHtml(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');

// The agents' Markdown reports as email HTML: headings, bullet lists, paragraphs and bold only.
// Everything is escaped first.
function markdownToEmailHtml(markdown) {
    const blocks = [];
    let list = [];
    let para = [];
    const flushPara = () => {
        if (para.length) blocks.push(emailParagraph(inline(para.join(' '))));
        para = [];
    };
    const flushList = () => {
        if (list.length) blocks.push(emailList(list.map(inline)));
        list = [];
    };
    for (const raw of String(markdown || '').split(/\r?\n/)) {
        const line = raw.trim();
        const heading = /^#{1,6}\s+(.*)$/.exec(line);
        const item = /^[-*]\s+(.*)$/.exec(line) || /^\d+[.)]\s+(.*)$/.exec(line);
        if (!line) {
            flushPara();
            flushList();
        } else if (heading) {
            flushPara();
            flushList();
            blocks.push(emailParagraph(`<strong>${inline(heading[1])}</strong>`));
        } else if (item) {
            flushPara();
            list.push(item[1]);
        } else {
            flushList();
            para.push(line);
        }
    }
    flushPara();
    flushList();
    return blocks.join('\n');
}

function reportEmail({ cadence, run, waitingPosts, adminUrl, siteUrl }) {
    const title = { daily: 'Daily marketing note', weekly: 'Weekly marketing report', monthly: 'Monthly marketing report' }[cadence];
    const waiting = waitingPosts > 0
        ? emailParagraph(`<strong>${waitingPosts} social media post${waitingPosts === 1 ? ' is' : 's are'} waiting for your approval.</strong> Nothing is published until you approve it.`)
        : '';
    const problems = run.steps.filter((s) => !s.ok);
    const problemText = problems.length
        ? emailParagraph(`Some agents didn't finish: ${escapeHtml(problems.map((s) => `${s.agent} (${s.error})`).join('; '))}`)
        : '';
    return {
        subject: `${title}: ${String(run.headline || 'Urban Garage Sales').replace(/\s+/g, ' ').slice(0, 90)}`,
        html: emailLayout({
            siteUrl,
            preheader: run.headline || title,
            heading: title,
            body: [waiting, markdownToEmailHtml(run.report || run.summary || ''), problemText,
                emailParagraph(`AI cost of this run: US$${run.costUsd.toFixed(2)}.`)].filter(Boolean).join('\n'),
            button: { label: 'Open the Marketing tab', url: adminUrl },
            signoff: false,
            note: EMAIL_ADMIN_NOTE,
        }),
    };
}

module.exports = { cleanSignupSource, markdownToEmailHtml, reportEmail };
