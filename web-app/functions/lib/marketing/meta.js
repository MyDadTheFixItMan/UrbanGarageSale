// Facebook Page and Instagram (professional account) publishing and stats through the official
// Meta Graph API. Only called for posts the owner approved (see posts.publishProblem). The Page
// token comes from Secret Manager (META_PAGE_ACCESS_TOKEN) and is sent in the Authorization
// header, never in a URL, so it can't end up in logs. `fetchImpl` is injectable for tests
// (functions/test/marketingMeta.test.js).

const DEFAULT_VERSION = 'v24.0';

class MetaError extends Error {
    constructor(message, status) {
        super(message);
        this.status = status;
    }
}

function metaClient({ token, pageId, igUserId, version = DEFAULT_VERSION, fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
    const base = `https://graph.facebook.com/${version}`;

    async function call(method, path, params = {}) {
        const url = new URL(`${base}/${path}`);
        const init = { method, headers: { Authorization: `Bearer ${token}` } };
        if (method === 'GET') {
            for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
        } else {
            init.headers['Content-Type'] = 'application/x-www-form-urlencoded';
            init.body = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
        }
        const res = await fetchImpl(url.toString(), init);
        let body = null;
        try {
            body = await res.json();
        } catch {
            body = null;
        }
        if (!res.ok || body?.error) {
            const message = body?.error?.message || `HTTP ${res.status}`;
            throw new MetaError(`Meta API: ${String(message).slice(0, 300)}`, res.status);
        }
        return body;
    }

    const connected = {
        facebook: Boolean(token && pageId),
        instagram: Boolean(token && igUserId),
    };

    // Photo post on the Page. The caption carries the link, which Facebook makes clickable.
    async function publishFacebook({ imageUrl, message }) {
        const result = await call('POST', `${pageId}/photos`, { url: imageUrl, caption: message, published: true });
        const postId = result.post_id || result.id;
        return { platformPostId: postId, url: `https://www.facebook.com/${postId}` };
    }

    // Instagram needs a media container first, then publishing it once Instagram has the image.
    async function publishInstagram({ imageUrl, message }) {
        const container = await call('POST', `${igUserId}/media`, { image_url: imageUrl, caption: message });
        for (let i = 0; i < 6; i++) {
            const { status_code: status } = await call('GET', container.id, { fields: 'status_code' });
            if (status === 'FINISHED') break;
            if (status === 'ERROR' || status === 'EXPIRED') throw new MetaError(`Instagram couldn't process the image (${status})`);
            await sleep(5000);
        }
        const published = await call('POST', `${igUserId}/media_publish`, { creation_id: container.id });
        const { permalink } = await call('GET', published.id, { fields: 'permalink' }).catch(() => ({}));
        return { platformPostId: published.id, url: permalink || null };
    }

    async function publish(platform, payload) {
        if (platform === 'facebook') return publishFacebook(payload);
        if (platform === 'instagram') return publishInstagram(payload);
        throw new MetaError(`${platform} isn't published through Meta`);
    }

    // Engagement on a published post. Each figure Meta won't give is left out, not guessed.
    async function postStats(platform, platformPostId) {
        const stats = {};
        if (platform === 'facebook') {
            const post = await call('GET', platformPostId, { fields: 'reactions.summary(total_count),comments.summary(total_count),shares' }).catch(() => null);
            if (post) {
                stats.reactions = post.reactions?.summary?.total_count ?? 0;
                stats.comments = post.comments?.summary?.total_count ?? 0;
                stats.shares = post.shares?.count ?? 0;
            }
            const insights = await call('GET', `${platformPostId}/insights`, { metric: 'post_impressions_unique,post_clicks' }).catch(() => null);
            for (const m of insights?.data || []) {
                if (m.name === 'post_impressions_unique') stats.reach = m.values?.[0]?.value ?? null;
                if (m.name === 'post_clicks') stats.clicks = m.values?.[0]?.value ?? null;
            }
        } else if (platform === 'instagram') {
            const insights = await call('GET', `${platformPostId}/insights`, { metric: 'reach,likes,comments,shares,saved' }).catch(() => null);
            for (const m of insights?.data || []) stats[m.name === 'saved' ? 'saves' : m.name] = m.values?.[0]?.value ?? null;
        }
        return stats;
    }

    async function audience() {
        const result = {};
        if (connected.facebook) {
            const page = await call('GET', pageId, { fields: 'followers_count' }).catch(() => null);
            if (page) result.facebookFollowers = page.followers_count ?? null;
        }
        if (connected.instagram) {
            const ig = await call('GET', igUserId, { fields: 'followers_count' }).catch(() => null);
            if (ig) result.instagramFollowers = ig.followers_count ?? null;
        }
        return result;
    }

    return { connected, publish, postStats, audience };
}

module.exports = { metaClient, MetaError, DEFAULT_VERSION };
