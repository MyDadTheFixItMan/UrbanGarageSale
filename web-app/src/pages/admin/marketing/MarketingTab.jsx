import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, Loader2, Play } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { marketingApi, MARKETING_KEY } from './marketingApi';
import { formatWhen, groupPosts, phaseLine, spendSummary, toDate } from './marketingView';
import PostCard from './PostCard';
import { OverviewSection, PlanSection, ReportsSection, TeamSection, TownsSection } from './MarketingSections';
import { DraftsSection, LaunchSection } from './LaunchSections';

const RUN_COST_HINT = { daily: 'about US$0.30', weekly: 'about US$1', monthly: 'about US$2' };

function Switch({ on, label }) {
    return <Badge className={on ? 'bg-green-100 text-green-900' : 'bg-slate-200 text-slate-800'}>{label}: {on ? 'on' : 'off'}</Badge>;
}

// The admin dashboard's Marketing tab: the AI marketing department at work, and the owner's
// approval queue for social media posts.
export default function MarketingTab() {
    const queryClient = useQueryClient();
    const [section, setSection] = useState('approvals');
    const opts = { staleTime: 30 * 1000 };
    const { data: state = {} } = useQuery({ queryKey: [MARKETING_KEY, 'state'], queryFn: marketingApi.state, ...opts, refetchInterval: (q) => (q.state.data?.running ? 15000 : false) });
    const { data: status = null } = useQuery({ queryKey: [MARKETING_KEY, 'status'], queryFn: marketingApi.status, staleTime: 5 * 60 * 1000 });
    const { data: snapshot = null } = useQuery({ queryKey: [MARKETING_KEY, 'snapshot'], queryFn: marketingApi.latestSnapshot, ...opts });
    const { data: runs = [] } = useQuery({ queryKey: [MARKETING_KEY, 'runs'], queryFn: () => marketingApi.runs(30), ...opts });
    const { data: posts = [], isLoading: postsLoading } = useQuery({ queryKey: [MARKETING_KEY, 'posts'], queryFn: () => marketingApi.posts(100), ...opts });
    const { data: audit = [] } = useQuery({ queryKey: [MARKETING_KEY, 'audit'], queryFn: () => marketingApi.audit(50), enabled: section === 'team', ...opts });

    const groups = groupPosts(posts);
    const spend = spendSummary(state, status);
    const running = state.running && Date.now() - (toDate(state.running.since)?.getTime() ?? 0) < 35 * 60 * 1000 ? state.running : null;

    const runNow = useMutation({
        mutationFn: (cadence) => marketingApi.runNow(cadence),
        onMutate: () => setTimeout(() => queryClient.invalidateQueries({ queryKey: [MARKETING_KEY, 'state'] }), 2000),
        onSuccess: (result) => {
            if (result?.skipped) toast.info(`Not started: ${result.skipped}`);
            else toast.success(`Run finished: ${result.posts} new post(s), US$${Number(result.costUsd).toFixed(2)}${result.ok ? '' : ', with some problems (see Reports)'}`);
            queryClient.invalidateQueries({ queryKey: [MARKETING_KEY] });
        },
        onError: (error) => {
            toast.error(error.message);
            queryClient.invalidateQueries({ queryKey: [MARKETING_KEY] });
        },
    });
    const start = (cadence) => {
        if (window.confirm(`Run the ${cadence} cycle now? It uses the Claude API (${RUN_COST_HINT[cadence]}) and can take a few minutes. Nothing is published.`)) runNow.mutate(cadence);
    };

    return (
        <div className="space-y-6">
            <Card>
                <CardContent className="p-4 sm:p-6 space-y-4">
                    <div className="flex items-start gap-3">
                        <div className="w-10 h-10 rounded-xl bg-navy flex items-center justify-center shrink-0"><Bot className="w-5 h-5 text-white" /></div>
                        <div className="min-w-0">
                            <h2 className="text-lg font-bold text-navy">AI Marketing Department</h2>
                            <p className="text-sm text-slate-700">Eight AI specialists measure the business, plan campaigns and write posts. Nothing goes on social media until you approve it here.</p>
                            {phaseLine(runs[0]) && <p className="text-sm font-semibold text-navy mt-1">{phaseLine(runs[0])}</p>}
                        </div>
                    </div>
                    {status && (
                        <div className="flex flex-wrap gap-2">
                            <Switch on={status.schedule} label="Daily/weekly/monthly runs" />
                            <Switch on={status.publishEnabled} label="Publishing" />
                            <Switch on={status.facebookConnected} label="Facebook" />
                            <Switch on={status.instagramConnected} label="Instagram" />
                            <Switch on={status.claudeConfigured} label="Claude API" />
                        </div>
                    )}
                    <div className="text-sm text-slate-700 space-y-1">
                        <p>AI cost this month: US${spend.usd.toFixed(2)}{spend.budget ? ` of US$${spend.budget}` : ''}{status?.model ? ` · model ${status.model}` : ''}</p>
                        {['daily', 'weekly', 'monthly'].map((c) => state.last_runs?.[c] && (
                            <p key={c}>Last {c} run: {formatWhen(state.last_runs[c].at)}{state.last_runs[c].ok ? '' : ' (had problems)'}</p>
                        ))}
                        {state.last_error && <p className="text-red-700">Last error ({formatWhen(state.last_error.at)}): {state.last_error.message}</p>}
                    </div>
                    {running ? (
                        <p className="flex items-center gap-2 text-sm text-navy"><Loader2 className="w-4 h-4 animate-spin" /> The {running.cadence} cycle is running (started {formatWhen(running.since)}). You can leave this page.</p>
                    ) : (
                        <div className="flex flex-wrap gap-2">
                            {['daily', 'weekly', 'monthly'].map((c) => (
                                <Button key={c} variant="outline" size="sm" onClick={() => start(c)} disabled={runNow.isPending || status?.claudeConfigured === false}>
                                    {runNow.isPending && runNow.variables === c ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Play className="w-4 h-4 mr-2" />}Run {c} now
                                </Button>
                            ))}
                        </div>
                    )}
                </CardContent>
            </Card>

            <Tabs value={section} onValueChange={setSection} className="space-y-4">
                <TabsList className="bg-white border border-slate-200 rounded-lg p-1 w-full justify-start overflow-x-auto md:overflow-visible md:flex-wrap">
                    <TabsTrigger value="approvals" className="text-xs md:text-sm whitespace-nowrap gap-1">
                        Approvals {groups.waiting.length > 0 && <Badge className="bg-amber-500 text-white text-xs">{groups.waiting.length}</Badge>}
                    </TabsTrigger>
                    <TabsTrigger value="launch" className="text-xs md:text-sm whitespace-nowrap">Launch</TabsTrigger>
                    <TabsTrigger value="drafts" className="text-xs md:text-sm whitespace-nowrap">Drafts</TabsTrigger>
                    <TabsTrigger value="overview" className="text-xs md:text-sm whitespace-nowrap">Overview</TabsTrigger>
                    <TabsTrigger value="towns" className="text-xs md:text-sm whitespace-nowrap">Towns</TabsTrigger>
                    <TabsTrigger value="plan" className="text-xs md:text-sm whitespace-nowrap">Plan</TabsTrigger>
                    <TabsTrigger value="reports" className="text-xs md:text-sm whitespace-nowrap">Reports</TabsTrigger>
                    <TabsTrigger value="team" className="text-xs md:text-sm whitespace-nowrap">Settings & log</TabsTrigger>
                </TabsList>

                <TabsContent value="approvals" className="space-y-4">
                    {postsLoading && <div className="flex justify-center py-8"><Loader2 className="w-6 h-6 animate-spin text-navy" /></div>}
                    {!postsLoading && groups.waiting.length === 0 && <p className="text-sm text-slate-700 py-4 text-center">No posts waiting for you. The team drafts new ones every morning while the daily run is on.</p>}
                    {groups.waiting.map((p) => <PostCard key={`${p.id}-${p.version}`} post={p} status={status} />)}
                    {groups.upcoming.length > 0 && <h3 className="font-semibold text-navy pt-4">Approved, being revised or failed</h3>}
                    {groups.upcoming.map((p) => <PostCard key={`${p.id}-${p.version}`} post={p} status={status} />)}
                    {groups.done.length > 0 && <h3 className="font-semibold text-navy pt-4">Published and rejected</h3>}
                    {groups.done.slice(0, 20).map((p) => <PostCard key={`${p.id}-${p.version}`} post={p} status={status} />)}
                </TabsContent>
                <TabsContent value="launch"><LaunchSection run={runs[0]} snapshot={snapshot} state={state} status={status} /></TabsContent>
                <TabsContent value="drafts"><DraftsSection runs={runs} /></TabsContent>
                <TabsContent value="overview"><OverviewSection snapshot={snapshot} state={state} status={status} waitingCount={groups.waiting.length} /></TabsContent>
                <TabsContent value="towns"><TownsSection snapshot={snapshot} /></TabsContent>
                <TabsContent value="plan"><PlanSection runs={runs} /></TabsContent>
                <TabsContent value="reports"><ReportsSection runs={runs} /></TabsContent>
                <TabsContent value="team"><TeamSection runs={runs} audit={audit} state={state} posts={posts} /></TabsContent>
            </Tabs>
        </div>
    );
}
