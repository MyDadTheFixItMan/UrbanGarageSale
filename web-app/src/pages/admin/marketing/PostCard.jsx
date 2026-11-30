import React, { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, Download, Loader2, MessageSquareText, X, ExternalLink, Copy } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Textarea } from '@/components/ui/textarea';
import { marketingApi, MARKETING_KEY } from './marketingApi';
import { renderPostGraphic } from './postGraphic';
import { AUDIENCE_LABEL, PLATFORM_LABEL, POST_STATUS, approvalNote, formatWhen } from './marketingView';

const TONES = {
    amber: 'bg-amber-100 text-amber-900',
    blue: 'bg-blue-100 text-blue-900',
    green: 'bg-green-100 text-green-900',
    navy: 'bg-navy text-white',
    red: 'bg-red-100 text-red-900',
    slate: 'bg-slate-200 text-slate-700',
};

function Field({ label, children }) {
    return (
        <div>
            <dt className="text-xs font-semibold uppercase tracking-wide text-slate-600">{label}</dt>
            <dd className="text-sm text-slate-800 mt-0.5 whitespace-pre-line">{children || '–'}</dd>
        </div>
    );
}

// One social post: the finished image, the full wording and why the team recommends it, with the
// owner's three choices. The image shown is the one approved (its bytes go to the server).
export default function PostCard({ post, status }) {
    const queryClient = useQueryClient();
    const [image, setImage] = useState(null);
    const [mode, setMode] = useState(null); // 'request_changes' | 'reject' | null
    const [notes, setNotes] = useState('');
    const waiting = post.status === 'pending_approval';
    const statusInfo = POST_STATUS[post.status] || { label: post.status, tone: 'slate' };
    const text = `${post.caption}${post.hashtags?.length ? `\n\n${post.hashtags.map((t) => `#${t}`).join(' ')}` : ''}`;

    // Redrawn for every version, so the image always matches the words being approved. Keyed on the
    // graphic's content, not the object, so a refetch doesn't redraw it.
    const graphicKey = JSON.stringify(post.graphic ?? null);
    useEffect(() => {
        let live = true;
        setImage(null);
        renderPostGraphic(JSON.parse(graphicKey)).then((result) => live && setImage(result));
        return () => { live = false; };
    }, [post.id, post.version, graphicKey]);

    const review = useMutation({
        mutationFn: (action) => marketingApi.review({
            postId: post.id,
            version: post.version,
            action,
            notes,
            imageBase64: action === 'approve' ? image?.base64 : undefined,
        }),
        onSuccess: (_, action) => {
            toast.success({ approve: 'Approved', reject: 'Rejected', request_changes: 'Sent back to the team for changes', mark_posted: 'Marked as posted' }[action]);
            setMode(null);
            setNotes('');
            queryClient.invalidateQueries({ queryKey: [MARKETING_KEY] });
        },
        onError: (error) => toast.error(error.message),
    });

    const copyText = async () => {
        try {
            await navigator.clipboard.writeText(text);
            toast.success('Post wording copied');
        } catch {
            toast.error("Couldn't copy; select the text instead");
        }
    };

    return (
        <Card>
            <CardContent className="p-4 sm:p-6">
                <div className="flex flex-wrap items-center gap-2 mb-4">
                    <Badge className={TONES[statusInfo.tone]}>{statusInfo.label}</Badge>
                    <Badge variant="outline">{PLATFORM_LABEL[post.platform] || post.platform}</Badge>
                    <span className="text-sm text-slate-700">{formatWhen(post.scheduled_for)}</span>
                    {post.version > 1 && <span className="text-xs text-slate-600">Version {post.version}</span>}
                </div>
                <div className="grid gap-6 md:grid-cols-[minmax(0,280px)_1fr]">
                    <div>
                        {image
                            ? <img src={image.dataUrl} alt={`Post image: ${post.graphic?.headline || ''}`} className="w-full rounded-lg border border-slate-200" />
                            : <div className="aspect-[4/5] w-full rounded-lg bg-slate-100 flex items-center justify-center"><Loader2 className="w-6 h-6 animate-spin text-navy" /></div>}
                        {image && (post.platform === 'pinterest' || post.status === 'approved') && (
                            <a href={image.dataUrl} download={`urban-garage-sales-${post.id}.jpg`} className="mt-2 inline-flex items-center gap-1 text-sm text-navy underline">
                                <Download className="w-4 h-4" /> Download image
                            </a>
                        )}
                    </div>
                    <div className="space-y-4 min-w-0">
                        <div className="rounded-lg bg-slate-50 p-3 text-sm text-slate-800 whitespace-pre-line break-words">{text}</div>
                        <button type="button" onClick={copyText} className="inline-flex items-center gap-1 text-sm text-navy underline"><Copy className="w-4 h-4" /> Copy wording</button>
                        <dl className="grid gap-3 sm:grid-cols-2">
                            <Field label="Campaign objective">{post.objective}</Field>
                            <Field label="Target audience">{AUDIENCE_LABEL[post.audience] || post.audience}</Field>
                            <Field label="Target area">{post.target_area}</Field>
                            <Field label="Expected outcome (AI estimate)">{post.expected_outcome}</Field>
                            <Field label="Link">
                                {post.link_url ? <a href={post.link_url} target="_blank" rel="noopener noreferrer" className="text-navy underline break-all inline-flex items-center gap-1">{post.link_path} <ExternalLink className="w-3 h-3" /></a> : '–'}
                            </Field>
                            <Field label="Campaign">{post.campaign}</Field>
                        </dl>
                        <Field label="Why the team recommends it">{post.rationale}</Field>
                        {post.revision_note && <Field label="Changed in this version">{post.revision_note}</Field>}
                        {post.last_decision?.notes && post.status !== 'pending_approval' && <Field label="Your note">{post.last_decision.notes}</Field>}
                        {post.publish_error && <p className="text-sm text-red-700">{post.publish_error}</p>}
                        {post.published?.url && <a href={post.published.url} target="_blank" rel="noopener noreferrer" className="text-sm text-navy underline">View the published post</a>}
                        {post.stats && (
                            <p className="text-sm text-slate-700">Engagement (from {PLATFORM_LABEL[post.platform]}): {Object.entries(post.stats).map(([k, v]) => `${k} ${v ?? '–'}`).join(' · ')}</p>
                        )}

                        {waiting && <p className="text-sm text-slate-700">{approvalNote(post, status)}</p>}

                        {mode && (
                            <div className="space-y-2">
                                <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={mode === 'request_changes' ? 'What should the team change?' : 'Why not? (optional; the team learns from it)'} aria-label="Notes for the marketing team" maxLength={2000} />
                                <div className="flex gap-2">
                                    <Button onClick={() => review.mutate(mode)} disabled={review.isPending || (mode === 'request_changes' && !notes.trim())}>
                                        {review.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                                        {mode === 'request_changes' ? 'Send back for changes' : 'Reject post'}
                                    </Button>
                                    <Button variant="outline" onClick={() => setMode(null)}>Cancel</Button>
                                </div>
                            </div>
                        )}

                        {!mode && (
                            <div className="flex flex-wrap gap-2">
                                {waiting && (
                                    <Button onClick={() => review.mutate('approve')} disabled={!image || review.isPending} className="bg-green-700 hover:bg-green-800 text-white">
                                        {review.isPending ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Check className="w-4 h-4 mr-2" />}Approve
                                    </Button>
                                )}
                                {['pending_approval', 'approved', 'publish_failed'].includes(post.status) && (
                                    <Button variant="outline" onClick={() => setMode('request_changes')}><MessageSquareText className="w-4 h-4 mr-2" />Request changes</Button>
                                )}
                                {['pending_approval', 'approved', 'publish_failed', 'changes_requested'].includes(post.status) && (
                                    <Button variant="outline" onClick={() => setMode('reject')} className="text-red-700"><X className="w-4 h-4 mr-2" />Reject</Button>
                                )}
                                {post.status === 'approved' && post.auto_publish === false && (
                                    <Button variant="outline" onClick={() => review.mutate('mark_posted')} disabled={review.isPending}>I've posted it</Button>
                                )}
                            </div>
                        )}
                        {post.approval?.by_email && (
                            <p className="text-xs text-slate-600">Approved by {post.approval.by_email} on {formatWhen(post.approval.at)} (version {post.approval.version}).</p>
                        )}
                    </div>
                </div>
            </CardContent>
        </Card>
    );
}
