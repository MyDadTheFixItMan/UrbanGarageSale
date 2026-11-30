import React, { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Copy, Download, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { marketingApi, MARKETING_KEY } from './marketingApi';
import { AUDIENCE_LABEL, DRAFT_KIND_LABEL, EXPANSION_THRESHOLD, formatWhen, linksCsv, recentDrafts, spendSummary, targetSuburbRows } from './marketingView';

const Measured = () => <Badge className="bg-green-100 text-green-900 font-semibold">Measured</Badge>;
const Estimate = () => <Badge className="bg-amber-100 text-amber-900 font-semibold">AI estimate</Badge>;

async function copy(text, what) {
    try {
        await navigator.clipboard.writeText(text);
        toast.success(`${what} copied`);
    } catch {
        toast.error("Couldn't copy; select the text instead");
    }
}

// ---------- Launch: the owner's brief against the measured figures ----------
export function LaunchSection({ run, snapshot, state, status }) {
    const launch = run?.launch;
    const rows = targetSuburbRows(snapshot, state?.settings);
    const s = snapshot?.snapshot;
    const spend = spendSummary(state, status);
    return (
        <div className="space-y-6">
            <Card>
                <CardHeader><CardTitle className="text-base">Launch plan</CardTitle></CardHeader>
                <CardContent className="space-y-2 text-sm text-slate-800">
                    {launch?.phase ? (
                        <>
                            <p><strong>{launch.phase.name}</strong> ({launch.phase.from} to {launch.phase.to === '2999-12-31' ? 'ongoing' : launch.phase.to}) · launch {status?.launchDate || '2027-02-01'}{launch.daysToLaunch > 0 ? `, ${launch.daysToLaunch} days away` : ''}</p>
                            <p>Goal: {launch.phase.goal}</p>
                            <p className="text-slate-700">{launch.sellersFirst ? 'Sellers first: not every target suburb has 15 live sales on a typical weekend yet, so effort goes to sellers.' : 'Every target suburb has 15+ live sales on a typical weekend: the team can shift to buyers and consider the next suburb.'}</p>
                            {run.postPlan && <p className="text-slate-700">Social calendar: {run.postPlan.target} post(s) planned up to {run.postPlan.until} for this phase; {run.postPlan.waiting} waiting for you.</p>}
                        </>
                    ) : <p>The plan shows here after the first run.</p>}
                </CardContent>
            </Card>

            <Card>
                <CardHeader>
                    <CardTitle className="text-base">Target suburbs: live sales per weekend</CardTitle>
                    <p className="text-sm text-slate-700 mt-1"><Measured /> Expand only when a suburb has {EXPANSION_THRESHOLD} or more live sales on a typical weekend (average of the last 4).</p>
                </CardHeader>
                <CardContent className="overflow-x-auto">
                    {rows.length ? (
                        <table className="w-full text-sm min-w-[420px]">
                            <thead><tr className="text-left text-slate-600"><th className="py-2 pr-3">Suburb</th><th className="pr-3">Coming weekend</th><th className="pr-3">Typical weekend</th><th>Ready to expand</th></tr></thead>
                            <tbody>{rows.map((r) => (
                                <tr key={r.suburb} className="border-t border-slate-100"><td className="py-2 pr-3 font-medium">{r.suburb}</td><td className="pr-3">{r.nextWeekend}</td><td className="pr-3">{r.typical}</td><td>{r.ready ? <Badge className="bg-green-100 text-green-900">Yes</Badge> : `${Math.max(0, Math.ceil(EXPANSION_THRESHOLD - r.typical))} short`}</td></tr>
                            ))}</tbody>
                        </table>
                    ) : <p className="text-sm text-slate-700">No target suburbs yet. Set them under Settings & log.</p>}
                </CardContent>
            </Card>

            {s?.activation && (
                <Card>
                    <CardHeader><CardTitle className="text-base">Activation</CardTitle></CardHeader>
                    <CardContent className="text-sm text-slate-800 space-y-1">
                        <p><Measured /> Sellers who listed a sale: <strong>{s.activation.sellers}</strong> ({s.activation.sellerRatePct ?? '–'}% of users)</p>
                        <p><Measured /> Buyers who saved a sale: <strong>{s.activation.buyers}</strong> ({s.activation.buyerRatePct ?? '–'}% of users)</p>
                        <p className="text-xs text-slate-600">Directions opened and visits aren't recorded yet (needs GA4 events).</p>
                    </CardContent>
                </Card>
            )}

            {s?.cohorts && (
                <Card>
                    <CardHeader><CardTitle className="text-base">Retention by sign-up week</CardTitle></CardHeader>
                    <CardContent className="overflow-x-auto">
                        <p className="text-sm text-slate-700 mb-2"><Measured /> % who saved or listed a sale in their week 1, 2, 4, 8 and 12. People who only browse aren't counted until GA4 is added.</p>
                        {s.cohorts.length ? (
                            <table className="w-full text-sm min-w-[480px]">
                                <thead><tr className="text-left text-slate-600"><th className="py-2 pr-3">Week of</th><th className="pr-3">Users</th>{[1, 2, 4, 8, 12].map((w) => <th key={w} className="pr-3">Wk {w}</th>)}</tr></thead>
                                <tbody>{s.cohorts.map((c) => (
                                    <tr key={c.week} className="border-t border-slate-100"><td className="py-2 pr-3">{c.week}</td><td className="pr-3">{c.users}</td>{[1, 2, 4, 8, 12].map((w) => <td key={w} className="pr-3">{c[`week${w}`] === null ? '–' : `${c[`week${w}`]}%`}</td>)}</tr>
                                ))}</tbody>
                            </table>
                        ) : <p className="text-sm text-slate-700">No sign-ups in the last 12 weeks.</p>}
                    </CardContent>
                </Card>
            )}

            <Card>
                <CardHeader><CardTitle className="text-base">Cost per new user by channel (this month)</CardTitle></CardHeader>
                <CardContent className="text-sm text-slate-800 space-y-2">
                    {launch?.cac?.length ? launch.cac.map((c) => (
                        <p key={c.source}>{c.source}: A${c.spendAud} spent, {c.registrationsThisMonth} sign-ups, {c.costPerUserAud === null ? 'no sign-ups yet' : `A$${c.costPerUserAud} each`}{c.costAboveValue && <Badge className="ml-2 bg-red-100 text-red-900">Costs more than a user is worth</Badge>}</p>
                    )) : <p>No advertising spend entered this month.</p>}
                    <p className="text-xs text-slate-600"><Estimate /> A user's value is estimated from listing fees paid so far (revenue per seller × share of users who sell).</p>
                    <p className="text-xs text-slate-600">Advertising spend this month: {spend.advertisingAud === null ? 'not entered' : `A$${spend.advertisingAud}`}{state?.settings?.adWeeklyCapAud ? ` · weekly cap A$${state.settings.adWeeklyCapAud}` : ''}{state?.settings?.adBudgetTotalAud ? ` · total budget A$${state.settings.adBudgetTotalAud}` : ''}</p>
                </CardContent>
            </Card>
        </div>
    );
}

// ---------- Drafts: material the owner uses by hand ----------
export function DraftsSection({ runs }) {
    const { drafts, videos } = recentDrafts(runs);
    if (!drafts.length && !videos.length) return <p className="text-sm text-slate-700 py-6 text-center">No drafts yet. The specialists write them on the weekly and monthly runs.</p>;
    return (
        <div className="space-y-4">
            <p className="text-sm text-slate-700">Ready-to-use material from the team. Nothing here is sent or posted: you copy it and use it yourself. Facebook group posts must be posted by you personally, following each group's rules.</p>
            {drafts.map((d, i) => (
                <Card key={`d${i}`}>
                    <CardContent className="p-4 space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-navy">{d.title}</span>
                            <Badge variant="outline">{DRAFT_KIND_LABEL[d.kind] || d.kind}</Badge>
                            <Badge variant="outline">{AUDIENCE_LABEL[d.audience]}</Badge>
                            {d.area && <Badge variant="outline">{d.area}</Badge>}
                        </div>
                        <p className="text-xs text-slate-600">{d.how_to_use} · {formatWhen(d.at)}</p>
                        <div className="rounded-lg bg-slate-50 p-3 text-sm text-slate-800 whitespace-pre-line break-words">{d.body}</div>
                        <button type="button" onClick={() => copy(d.body, 'Draft')} className="inline-flex items-center gap-1 text-sm text-navy underline"><Copy className="w-4 h-4" /> Copy</button>
                    </CardContent>
                </Card>
            ))}
            {videos.length > 0 && <h3 className="font-semibold text-navy pt-2">Video ads (Google Veo)</h3>}
            {videos.map((v, i) => (
                <Card key={`v${i}`}>
                    <CardContent className="p-4 space-y-2 text-sm">
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-navy">{v.title}</span>
                            <Badge variant="outline">{v.duration_seconds ? `${v.duration_seconds} s` : 'video'}</Badge>
                            <Badge variant="outline">{AUDIENCE_LABEL[v.audience]}</Badge>
                            {v.aspect_ratios?.length > 0 && <Badge variant="outline">{v.aspect_ratios.join(', ')}</Badge>}
                        </div>
                        <p><strong>Hook:</strong> {v.hook}</p>
                        <p className="whitespace-pre-line">{v.script}</p>
                        <ul className="list-disc pl-5">{(v.shots || []).map((s, j) => <li key={j}>{s}</li>)}</ul>
                        {v.veo_prompt && (
                            <>
                                <p className="font-semibold text-navy">Veo prompt</p>
                                <div className="rounded-lg bg-slate-50 p-3 whitespace-pre-line break-words">{v.veo_prompt}</div>
                                <button type="button" onClick={() => copy(v.veo_prompt, 'Veo prompt')} className="inline-flex items-center gap-1 text-sm text-navy underline"><Copy className="w-4 h-4" /> Copy Veo prompt</button>
                            </>
                        )}
                    </CardContent>
                </Card>
            ))}
        </div>
    );
}

// ---------- Settings: the brief's blanks ----------
const PLATFORM_CHOICES = [['facebook', 'Facebook'], ['instagram', 'Instagram'], ['pinterest', 'Pinterest']];
const SPEND_CHOICES = [['facebook', 'Facebook'], ['instagram', 'Instagram'], ['google', 'Google'], ['tiktok', 'TikTok'], ['other', 'Other']];

export function LaunchSettings({ state, posts }) {
    const queryClient = useQueryClient();
    const settings = state?.settings || {};
    const [suburbs, setSuburbs] = useState((settings.targetSuburbs || []).join('; '));
    const [total, setTotal] = useState(settings.adBudgetTotalAud ?? '');
    const [cap, setCap] = useState(settings.adWeeklyCapAud ?? '');
    const [platforms, setPlatforms] = useState(settings.platforms || ['facebook', 'instagram']);
    const month = state?.adSpend?.bySource || {};
    const [spend, setSpend] = useState(Object.fromEntries(SPEND_CHOICES.map(([k]) => [k, month[k] ?? ''])));

    const save = useMutation({
        mutationFn: () => marketingApi.saveSettings({
            targetSuburbs: suburbs.split(/[;\n]/).map((x) => x.trim()).filter(Boolean),
            adBudgetTotalAud: total === '' ? null : Number(total),
            adWeeklyCapAud: cap === '' ? null : Number(cap),
            platforms,
            adSpendBySource: Object.fromEntries(Object.entries(spend).map(([k, v]) => [k, v === '' ? null : Number(v)])),
        }),
        onSuccess: () => {
            toast.success('Settings saved; the team uses them from the next run');
            queryClient.invalidateQueries({ queryKey: [MARKETING_KEY] });
        },
        onError: (error) => toast.error(error.message),
    });

    const downloadLinks = () => {
        const blob = new Blob([linksCsv(posts)], { type: 'text/csv' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'urban-garage-sales-links.csv';
        a.click();
        URL.revokeObjectURL(url);
    };

    return (
        <Card>
            <CardHeader><CardTitle className="text-base">Launch settings</CardTitle></CardHeader>
            <CardContent className="space-y-4">
                <p className="text-sm text-slate-700">The blanks in your launch brief. The team never spends money: the budget and cap are limits for the campaigns it drafts for your approval.</p>
                <div className="space-y-1">
                    <Label htmlFor="mk-suburbs">Target launch suburbs (separate with ;)</Label>
                    <Input id="mk-suburbs" value={suburbs} onChange={(e) => setSuburbs(e.target.value)} placeholder="Brunswick, VIC; Coburg, VIC; Northcote, VIC" />
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                        <Label htmlFor="mk-total">Total advertising budget (A$)</Label>
                        <Input id="mk-total" type="number" min="0" inputMode="decimal" value={total} onChange={(e) => setTotal(e.target.value)} />
                    </div>
                    <div className="space-y-1">
                        <Label htmlFor="mk-cap">Weekly cap (A$)</Label>
                        <Input id="mk-cap" type="number" min="0" inputMode="decimal" value={cap} onChange={(e) => setCap(e.target.value)} />
                    </div>
                </div>
                <fieldset className="space-y-1">
                    <legend className="text-sm font-medium">Social accounts the team drafts for</legend>
                    <div className="flex flex-wrap gap-4">
                        {PLATFORM_CHOICES.map(([value, label]) => (
                            <label key={value} className="flex items-center gap-2 text-sm">
                                <input type="checkbox" checked={platforms.includes(value)} onChange={(e) => setPlatforms(e.target.checked ? [...platforms, value] : platforms.filter((x) => x !== value))} />
                                {label}
                            </label>
                        ))}
                    </div>
                </fieldset>
                <fieldset className="space-y-1">
                    <legend className="text-sm font-medium">Advertising spent this month, by channel (A$)</legend>
                    <div className="grid gap-3 grid-cols-2 sm:grid-cols-5">
                        {SPEND_CHOICES.map(([key, label]) => (
                            <div key={key} className="space-y-1">
                                <Label htmlFor={`mk-spend-${key}`} className="text-xs">{label}</Label>
                                <Input id={`mk-spend-${key}`} type="number" min="0" inputMode="decimal" value={spend[key]} onChange={(e) => setSpend({ ...spend, [key]: e.target.value })} />
                            </div>
                        ))}
                    </div>
                </fieldset>
                <div className="flex flex-wrap gap-2">
                    <Button onClick={() => save.mutate()} disabled={save.isPending || !platforms.length}>{save.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Save settings</Button>
                    <Button variant="outline" onClick={downloadLinks}><Download className="w-4 h-4 mr-2" />Download links log (CSV)</Button>
                </div>
            </CardContent>
        </Card>
    );
}
