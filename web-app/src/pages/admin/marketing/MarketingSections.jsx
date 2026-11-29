import React, { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import SimpleMarkdown from './SimpleMarkdown';
import { marketingApi, MARKETING_KEY } from './marketingApi';
import { AGENTS, AUDIENCE_LABEL, campaignRows, formatWhen, latestPriorities, overviewTiles, spendSummary } from './marketingView';

export function Measured() {
    return <Badge className="bg-green-100 text-green-900 font-semibold">Measured</Badge>;
}
export function Estimate() {
    return <Badge className="bg-amber-100 text-amber-900 font-semibold">AI estimate</Badge>;
}
const Basis = ({ basis }) => (basis === 'measured' ? <Measured /> : <Estimate />);

function Empty({ children }) {
    return <p className="text-sm text-slate-700 py-6 text-center">{children}</p>;
}

// ---------- Overview ----------
export function OverviewSection({ snapshot, state, status, waitingCount }) {
    const tiles = overviewTiles(snapshot, state);
    const s = snapshot?.snapshot;
    const daily = useMemo(() => (s ? s.users.daily.map((d, i) => ({ day: d.day.slice(5), users: d.count, listings: s.listings.daily[i]?.count ?? 0 })) : []), [s]);
    const spend = spendSummary(state, status);
    if (!s) return <Empty>No figures yet. They appear after the first run (use "Run now" above, or wait for the 6am daily run once the schedule is on).</Empty>;
    return (
        <div className="space-y-6">
            <div className="flex items-center gap-2 text-sm text-slate-700"><Measured /> figures measured from the database on {formatWhen(snapshot.at)}. Test listings are left out.</div>
            <div className="grid grid-cols-2 lg:grid-cols-3 gap-4">
                {tiles.map((t) => (
                    <Card key={t.label}><CardContent className="p-4">
                        <p className="text-sm text-slate-700">{t.label}</p>
                        <p className="text-3xl font-bold text-navy mt-1">{t.value}</p>
                        <p className="text-xs text-slate-600 mt-1">{t.note}</p>
                    </CardContent></Card>
                ))}
            </div>
            <Card>
                <CardHeader><CardTitle className="text-base">New registrations and listings, last 30 days</CardTitle></CardHeader>
                <CardContent>
                    <div className="h-56">
                        <ResponsiveContainer width="100%" height="100%">
                            <BarChart data={daily}>
                                <CartesianGrid strokeDasharray="3 3" />
                                <XAxis dataKey="day" tick={{ fontSize: 11 }} />
                                <YAxis allowDecimals={false} />
                                <Tooltip />
                                <Bar dataKey="users" name="Registrations" fill="#1e3a5f" />
                                <Bar dataKey="listings" name="Listings" fill="#f97316" />
                            </BarChart>
                        </ResponsiveContainer>
                    </div>
                </CardContent>
            </Card>
            <Card>
                <CardHeader><CardTitle className="text-base">Where registrations come from</CardTitle></CardHeader>
                <CardContent className="overflow-x-auto">
                    <p className="text-sm text-slate-700 mb-3"><Measured /> First link a person arrived from (UTM tags). Posts tag their links, so each post's registrations and sellers show here. Recording started with this feature, so older accounts show as direct.</p>
                    <table className="w-full text-sm">
                        <thead><tr className="text-left text-slate-600"><th className="py-2 pr-3">Source</th><th className="pr-3">Registrations</th><th className="pr-3">Became sellers</th><th className="pr-3">Listings</th><th>Seller rate</th></tr></thead>
                        <tbody>
                            {campaignRows(snapshot).map((r) => (
                                <tr key={`${r.source}-${r.campaign}`} className="border-t border-slate-100">
                                    <td className="py-2 pr-3">{r.label}</td><td className="pr-3">{r.registrations}</td><td className="pr-3">{r.sellers}</td><td className="pr-3">{r.listings}</td><td>{r.sellerRate === null ? '–' : `${r.sellerRate}%`}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </CardContent>
            </Card>
            <Card>
                <CardHeader><CardTitle className="text-base">Marketing performance</CardTitle></CardHeader>
                <CardContent className="space-y-2 text-sm text-slate-800">
                    <p>Posts waiting for you: <strong>{waitingCount}</strong></p>
                    <p>AI cost this month: <strong>US${spend.usd.toFixed(2)}</strong>{spend.budget ? ` of a US$${spend.budget} budget (${spend.pct}%)` : ''} <Measured /></p>
                    <p>Advertising spend this month: <strong>{spend.advertisingAud === null ? 'not entered' : `A$${spend.advertisingAud}`}</strong> (enter it on the Team tab; cost per registration is worked out from it)</p>
                    {spend.advertisingAud > 0 && s.users.new30 > 0 && <p>Cost per new registration (30 days): <strong>A${(spend.advertisingAud / s.users.new30).toFixed(2)}</strong></p>}
                    <p>Revenue: <strong>A${s.revenue.totalAud}</strong> total, A${s.revenue.last30Aud} in 30 days, {s.revenue.paidListings} paid listings <Measured /></p>
                </CardContent>
            </Card>
            <Card>
                <CardHeader><CardTitle className="text-base">Not measured yet</CardTitle></CardHeader>
                <CardContent>
                    <ul className="list-disc pl-5 text-sm text-slate-700 space-y-1">{s.notMeasured.map((n) => <li key={n}>{n}</li>)}</ul>
                </CardContent>
            </Card>
        </div>
    );
}

// ---------- Towns ----------
const STATUS_TONE = { declining: 'bg-red-100 text-red-900', seller_gap: 'bg-amber-100 text-amber-900', buyer_gap: 'bg-blue-100 text-blue-900', strong: 'bg-green-100 text-green-900', emerging: 'bg-slate-100 text-slate-800', no_activity: 'bg-slate-200 text-slate-700' };

export function TownsSection({ snapshot }) {
    const [state, setState] = useState('all');
    const ranking = snapshot?.ranking || [];
    const states = [...new Set(ranking.map((t) => t.state))].sort();
    const shown = ranking.filter((t) => state === 'all' || t.state === state);
    if (!ranking.length) return <Empty>No towns yet. Towns appear once users or listings have a suburb.</Empty>;
    return (
        <Card>
            <CardHeader>
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <CardTitle className="text-base">Towns ranked by growth potential</CardTitle>
                    <Select value={state} onValueChange={setState}>
                        <SelectTrigger className="w-40" aria-label="Filter towns by state"><SelectValue /></SelectTrigger>
                        <SelectContent>
                            <SelectItem value="all">All states</SelectItem>
                            {states.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                        </SelectContent>
                    </Select>
                </div>
                <p className="text-sm text-slate-700 mt-2"><Measured /> counts. The ranking is worked out in code: potential weighs an existing audience, recent sign-ups and room to turn users into sellers, not population.</p>
            </CardHeader>
            <CardContent className="overflow-x-auto">
                <table className="w-full text-sm min-w-[640px]">
                    <thead><tr className="text-left text-slate-600"><th className="py-2 pr-3">Town</th><th className="pr-3">Users</th><th className="pr-3">New 30d</th><th className="pr-3">Sellers</th><th className="pr-3">Listings 30d (prev)</th><th className="pr-3">Live</th><th className="pr-3">Needs</th><th>Potential</th></tr></thead>
                    <tbody>
                        {shown.slice(0, 100).map((t) => (
                            <tr key={t.town} className="border-t border-slate-100">
                                <td className="py-2 pr-3 font-medium">{t.town}</td>
                                <td className="pr-3">{t.users}</td><td className="pr-3">{t.newUsers30}</td><td className="pr-3">{t.sellers}</td>
                                <td className="pr-3">{t.listings30} ({t.listingsPrev30})</td><td className="pr-3">{t.live}</td>
                                <td className="pr-3"><Badge className={STATUS_TONE[t.status]}>{t.statusLabel}</Badge></td>
                                <td>{t.potential}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </CardContent>
        </Card>
    );
}

// ---------- Plan ----------
export function PlanSection({ runs }) {
    const latest = runs.find((r) => r.objectives?.length) || runs[0];
    const priorities = latestPriorities(runs.slice(0, 3));
    if (!latest) return <Empty>No plan yet. The Director sets one on the first run.</Empty>;
    return (
        <div className="space-y-6">
            {latest.headline && <Card><CardContent className="p-4"><p className="font-semibold text-navy">{latest.headline}</p><p className="text-sm text-slate-700 mt-1">{latest.summary}</p></CardContent></Card>}
            <Card>
                <CardHeader><CardTitle className="text-base">Objectives (set by the AI Director, {latest.cadence} run {formatWhen(latest.at)})</CardTitle></CardHeader>
                <CardContent className="overflow-x-auto">
                    {latest.objectives?.length ? (
                        <table className="w-full text-sm min-w-[520px]">
                            <thead><tr className="text-left text-slate-600"><th className="py-2 pr-3">Objective</th><th className="pr-3">Area</th><th className="pr-3">Baseline</th><th className="pr-3">Target</th><th>By</th></tr></thead>
                            <tbody>{latest.objectives.map((o, i) => (
                                <tr key={i} className="border-t border-slate-100"><td className="py-2 pr-3">{o.objective}</td><td className="pr-3">{o.area}</td><td className="pr-3">{o.baseline}</td><td className="pr-3">{o.target}</td><td>{o.by}</td></tr>
                            ))}</tbody>
                        </table>
                    ) : <p className="text-sm text-slate-700">Objectives are set on weekly and monthly runs.</p>}
                    <p className="text-xs text-slate-600 mt-2">Baselines come from the measured figures; targets are the Director's estimates.</p>
                </CardContent>
            </Card>
            <Card>
                <CardHeader><CardTitle className="text-base">Recommendations</CardTitle></CardHeader>
                <CardContent className="space-y-4">
                    {priorities.map((p, i) => (
                        <div key={i} className="border-b border-slate-100 pb-4 last:border-0">
                            <div className="flex flex-wrap items-center gap-2">
                                <span className="font-semibold text-navy">{p.title}</span>
                                <Badge variant="outline">{p.priority}</Badge>
                                <Basis basis={p.basis} />
                                <Badge variant="outline">{AUDIENCE_LABEL[p.audience]}</Badge>
                                {p.area && <Badge variant="outline">{p.area}</Badge>}
                                {p.owner_approval_needed && <Badge className="bg-purple-100 text-purple-900">Needs your OK</Badge>}
                            </div>
                            <p className="text-sm text-slate-800 mt-1">{p.detail}</p>
                            {p.evidence && <p className="text-xs text-slate-600 mt-1">Evidence: {p.evidence}</p>}
                            {p.expected_outcome && <p className="text-xs text-slate-600">Expected (estimate): {p.expected_outcome}</p>}
                            {p.owner_approval_needed && <p className="text-xs text-purple-900">{p.approval_reason || 'Spending, prices, app changes, bulk messages and policy changes are never done automatically.'}</p>}
                        </div>
                    ))}
                    {latest.conflicts?.length > 0 && (
                        <div><p className="font-semibold text-sm text-navy">Disagreements the Director settled</p><ul className="list-disc pl-5 text-sm text-slate-700">{latest.conflicts.map((c, i) => <li key={i}>{c}</li>)}</ul></div>
                    )}
                </CardContent>
            </Card>
        </div>
    );
}

// ---------- Reports ----------
export function ReportsSection({ runs }) {
    const [selected, setSelected] = useState(null);
    const run = runs.find((r) => r.id === selected) || runs[0];
    if (!run) return <Empty>No reports yet.</Empty>;
    return (
        <div className="space-y-6">
            <Select value={run.id} onValueChange={setSelected}>
                <SelectTrigger className="w-full sm:w-96" aria-label="Choose a report"><SelectValue /></SelectTrigger>
                <SelectContent>{runs.map((r) => <SelectItem key={r.id} value={r.id}>{`${r.cadence} · ${formatWhen(r.at)}${r.ok ? '' : ' · had problems'}`}</SelectItem>)}</SelectContent>
            </Select>
            <Card>
                <CardHeader><CardTitle className="text-base capitalize">{run.cadence} report</CardTitle></CardHeader>
                <CardContent><SimpleMarkdown text={run.report || run.summary || 'The Director did not finish this run; see the agents below.'} /></CardContent>
            </Card>
            {Object.entries(run.specialists || {}).map(([id, r]) => (
                <Card key={id}>
                    <CardHeader><CardTitle className="text-base">{AGENTS.find((a) => a.id === id)?.name || id}</CardTitle></CardHeader>
                    <CardContent className="space-y-3 text-sm">
                        <p className="text-slate-800">{r.summary}</p>
                        {r.findings?.map((f, i) => <div key={i} className="flex gap-2 items-start"><Basis basis={f.basis} /><div><p>{f.finding}</p><p className="text-xs text-slate-600">{f.evidence}</p></div></div>)}
                        {r.recommendations?.map((p, i) => <p key={`r${i}`} className="text-slate-800"><strong>{p.title}</strong> ({AUDIENCE_LABEL[p.audience]}, {p.area}) {p.detail}</p>)}
                    </CardContent>
                </Card>
            ))}
            {run.competitorNotes && <Card><CardHeader><CardTitle className="text-base">Market research (outside information from the web)</CardTitle></CardHeader><CardContent><SimpleMarkdown text={run.competitorNotes} /></CardContent></Card>}
            {run.videoConcepts?.length > 0 && (
                <Card>
                    <CardHeader><CardTitle className="text-base">Video ideas to film</CardTitle></CardHeader>
                    <CardContent className="space-y-4 text-sm">
                        <p className="text-slate-700">The team can't film video, so these are scripts for you to shoot for TikTok, Reels or YouTube Shorts.</p>
                        {run.videoConcepts.map((v, i) => (
                            <div key={i} className="border-t border-slate-100 pt-3">
                                <p className="font-semibold text-navy">{v.title} <span className="font-normal text-slate-600">({v.platform}, {AUDIENCE_LABEL[v.audience]}, {v.target_area})</span></p>
                                <p><strong>Hook:</strong> {v.hook}</p>
                                <p className="whitespace-pre-line">{v.script}</p>
                                <ul className="list-disc pl-5">{v.shots.map((s, j) => <li key={j}>{s}</li>)}</ul>
                            </div>
                        ))}
                    </CardContent>
                </Card>
            )}
            <Card>
                <CardHeader><CardTitle className="text-base">What ran</CardTitle></CardHeader>
                <CardContent className="overflow-x-auto">
                    <table className="w-full text-sm min-w-[480px]">
                        <thead><tr className="text-left text-slate-600"><th className="py-2 pr-3">Agent</th><th className="pr-3">Result</th><th className="pr-3">Cost (US$)</th><th>Time</th></tr></thead>
                        <tbody>{run.steps.map((s, i) => (
                            <tr key={i} className="border-t border-slate-100">
                                <td className="py-2 pr-3">{AGENTS.find((a) => a.id === s.agent)?.name || s.agent}</td>
                                <td className="pr-3">{s.ok ? (s.note || 'Done') : <span className="text-red-700">{s.error}</span>}</td>
                                <td className="pr-3">{(s.costUsd || 0).toFixed(3)}</td>
                                <td>{s.ms ? `${Math.round(s.ms / 1000)} s` : '–'}</td>
                            </tr>
                        ))}</tbody>
                    </table>
                    <p className="text-sm text-slate-700 mt-2">Total US${(run.costUsd || 0).toFixed(3)} · model {run.model}{run.budgetStopped ? ' · stopped at the monthly budget' : ''}</p>
                    {run.rejectedDrafts?.length > 0 && <p className="text-sm text-slate-700 mt-2">{run.rejectedDrafts.length} draft post(s) failed the checks and were dropped: {run.rejectedDrafts.map((d) => d.problems.join(', ')).join('; ')}</p>}
                </CardContent>
            </Card>
        </div>
    );
}

// ---------- Team ----------
export function TeamSection({ runs, audit, state }) {
    const queryClient = useQueryClient();
    const [aud, setAud] = useState('');
    const save = useMutation({
        mutationFn: () => marketingApi.saveSettings({ advertisingSpendAud: Number(aud) }),
        onSuccess: () => { toast.success('Saved'); setAud(''); queryClient.invalidateQueries({ queryKey: [MARKETING_KEY] }); },
        onError: (error) => toast.error(error.message),
    });
    const lastStep = (id) => {
        for (const run of runs) {
            const step = run.steps?.find((s) => s.agent === id);
            if (step) return { ...step, at: run.at };
        }
        return null;
    };
    return (
        <div className="space-y-6">
            <div className="grid gap-4 sm:grid-cols-2">
                {AGENTS.map((a) => {
                    const step = lastStep(a.id);
                    return (
                        <Card key={a.id}><CardContent className="p-4">
                            <p className="font-semibold text-navy">{a.name}</p>
                            <p className="text-sm text-slate-700 mt-1">{a.job}</p>
                            <p className="text-xs text-slate-600 mt-2">{a.cadence}</p>
                            <p className="text-xs mt-1">{step ? (step.ok ? <span className="text-green-800">Last worked {formatWhen(step.at)}</span> : <span className="text-red-700">Last run failed: {step.error}</span>) : <span className="text-slate-600">Hasn't run yet</span>}</p>
                        </CardContent></Card>
                    );
                })}
            </div>
            <Card>
                <CardHeader><CardTitle className="text-base">Advertising spend this month</CardTitle></CardHeader>
                <CardContent className="space-y-2">
                    <p className="text-sm text-slate-700">The team never spends money. If you run paid ads, enter this month's total so reports can show cost per registration and seller. Current: {state?.advertising?.aud !== undefined ? `A$${state.advertising.aud} (${state.advertising.month})` : 'none entered'}.</p>
                    <div className="flex gap-2 max-w-sm">
                        <Input type="number" min="0" step="1" inputMode="decimal" value={aud} onChange={(e) => setAud(e.target.value)} placeholder="A$" aria-label="Advertising spend this month in dollars" />
                        <Button onClick={() => save.mutate()} disabled={aud === '' || save.isPending}>{save.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Save</Button>
                    </div>
                </CardContent>
            </Card>
            <Card>
                <CardHeader><CardTitle className="text-base">Approval and publishing log</CardTitle></CardHeader>
                <CardContent className="overflow-x-auto">
                    {audit.length ? (
                        <table className="w-full text-sm min-w-[480px]">
                            <tbody>{audit.map((e) => (
                                <tr key={e.id} className="border-t border-slate-100"><td className="py-2 pr-3 whitespace-nowrap">{formatWhen(e.at)}</td><td className="pr-3">{e.action.replace(/_/g, ' ')}</td><td className="text-slate-600 break-all">{e.actor === 'publisher' ? 'publisher' : 'admin'} ·{Object.entries(e.details || {}).map(([k, v]) => `${k}: ${v}`).join(', ')}</td></tr>
                            ))}</tbody>
                        </table>
                    ) : <p className="text-sm text-slate-700">Nothing yet.</p>}
                </CardContent>
            </Card>
        </div>
    );
}
