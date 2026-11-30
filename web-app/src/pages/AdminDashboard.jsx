import React, { useState, useEffect, useRef, Suspense, lazy } from 'react';
import { firebase } from '@/api/firebaseClient';
import { useQuery } from '@tanstack/react-query';
import { Shield, Loader2, Tag, DollarSign, TrendingUp, Clock, Mail, Users, BarChart3, Megaphone, Settings } from 'lucide-react';
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import { createPageUrl } from '../utils';
import { formatAud } from '@/lib/format';
import { ADMIN_KEY } from './admin/usePagedQuery';
import { ADMIN_TABS } from './admin/tabs';
import ListingsTab from './admin/ListingsTab';
import ApprovalTab from './admin/ApprovalTab';
import AnalyticsTab from './admin/AnalyticsTab';
import UsersTab from './admin/UsersTab';
import PaymentsTab from './admin/PaymentsTab';
import PromotionsCard from './admin/PromotionsCard';
import FreeListingCard from './admin/FreeListingCard';
import FreeListingCodesCard from './admin/FreeListingCodesCard';
import MessagesTab from './admin/MessagesTab';
import { PROMO_ROTATE_MS } from '@/lib/usePromotions';

// The AI marketing department's tab, loaded only when opened.
const MarketingTab = lazy(() => import('./admin/marketing/MarketingTab'));

// The tabs, in the order the daily jobs come up: approvals and messages first.
const TAB_LIST = [
    { value: 'pending', label: 'Listing Approval', short: 'Approval', icon: Clock },
    { value: 'messages', label: 'Messages', icon: Mail },
    { value: 'listings', label: 'Listings', icon: Tag },
    { value: 'users', label: 'Users', icon: Users },
    { value: 'payments', label: 'Payments', icon: DollarSign },
    { value: 'analytics', label: 'Analytics', icon: BarChart3 },
    { value: 'marketing', label: 'Marketing', icon: Megaphone },
    { value: 'settings', label: 'Settings', icon: Settings },
];

// A number at the top of the page that opens the tab it belongs to. `alert` draws the eye to
// work that is waiting.
function SummaryTile({ title, value, sub, icon: Icon, alert = false, onClick }) {
    return (
        <button
            type="button"
            onClick={onClick}
            className={`group text-left rounded-xl border bg-white p-3 sm:p-4 shadow-sm transition-colors hover:border-navy/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy focus-visible:ring-offset-2 ${alert ? 'border-brand-orange ring-1 ring-brand-orange/40' : 'border-slate-200'}`}
        >
            <div className="flex items-center justify-between gap-2">
                <p className="text-xs sm:text-sm font-medium text-slate-600">{title}</p>
                <Icon className={`w-4 h-4 sm:w-5 sm:h-5 shrink-0 ${alert ? 'text-brand-orange-dark' : 'text-slate-400 group-hover:text-navy'}`} aria-hidden="true" />
            </div>
            <p className={`mt-1 text-2xl sm:text-3xl font-bold ${alert ? 'text-brand-orange-darker' : 'text-navy'}`}>{value}</p>
            {sub && <p className="text-xs text-slate-600 mt-0.5">{sub}</p>}
        </button>
    );
}

// Height of anything fixed under the site header (the promotions ribbon), so the tab bar can
// stick just below it.
function useElementHeight() {
    const [node, setNode] = useState(null);
    const [height, setHeight] = useState(0);
    useEffect(() => {
        if (!node) {
            setHeight(0);
            return undefined;
        }
        const measure = () => setHeight(node.offsetHeight);
        measure();
        if (typeof ResizeObserver === 'undefined') return undefined;
        const observer = new ResizeObserver(measure);
        observer.observe(node);
        return () => observer.disconnect();
    }, [node]);
    return [setNode, height];
}

// Swallows a fetch error so one failing collection doesn't blank the whole dashboard.
const orEmpty = (label, fallback) => (fn) => async () => {
    try {
        return await fn();
    } catch (error) {
        console.error(`Error fetching ${label}:`, error);
        return fallback;
    }
};

// Signs out of the page unless the user is an admin whose session passed SMS 2FA.
function useAdminUser() {
    const [user, setUser] = useState(null);
    useEffect(() => {
        const init = async () => {
            if (!(await firebase.auth.isAuthenticated())) {
                window.location.href = '/login';
                return;
            }
            const userData = await firebase.auth.me();
            if (userData.role !== 'admin') {
                window.location.href = createPageUrl('Home');
                return;
            }
            // Admin data is only released to sessions that passed SMS 2FA (firestore.rules).
            if (!(await firebase.auth.hasSecondFactorSession())) {
                toast.error('Admin access requires two-factor authentication. Turn on 2FA in your Profile, then sign in again.');
                window.location.href = createPageUrl('Profile');
                return;
            }
            setUser(userData);
        };
        init();
    }, []);
    return user;
}

function usePromoRotation(count) {
    const [index, setIndex] = useState(0);
    useEffect(() => {
        if (count === 0) return;
        const interval = setInterval(() => setIndex((i) => (i + 1) % count), PROMO_ROTATE_MS);
        return () => clearInterval(interval);
    }, [count]);
    return index;
}

// Tab badges: work waiting on the Approval and Messages tabs.
const TAB_BADGE_STYLES = {
    pending: 'bg-brand-orange-dark hover:bg-brand-orange-dark text-white',
    messages: 'bg-blue-600 hover:bg-blue-600 text-white',
};

const SETTINGS_TRIGGER = 'h-11 sm:h-9 shrink-0 rounded-lg px-3 text-sm text-slate-600 hover:text-navy data-[state=active]:bg-slate-100 data-[state=active]:text-navy data-[state=active]:shadow-none';

export default function AdminDashboard() {
    const user = useAdminUser();
    const isAdmin = user?.role === 'admin';
    // ?tab= opens a given tab, e.g. coming back from a listing opened on the Approval tab.
    // Otherwise the page opens on approvals, the job done most often.
    const [activeTab, setActiveTab] = useState(() => {
        const tab = new URLSearchParams(window.location.search).get('tab');
        return ADMIN_TABS.includes(tab) ? tab : 'pending';
    });
    const [listingsFilter, setListingsFilter] = useState('all');
    const [paymentsDateFilter, setPaymentsDateFilter] = useState('all');
    const tabsRef = useRef(null);
    const tabListRef = useRef(null);
    const [ribbonRef, ribbonHeight] = useElementHeight();

    // Keeps ?tab= in the address, so a refresh stays on the same tab.
    const changeTab = (tab) => {
        setActiveTab(tab);
        const url = new URL(window.location.href);
        url.searchParams.set('tab', tab);
        window.history.replaceState(window.history.state, '', url);
    };
    // A missing or unknown ?tab= is replaced with the tab actually showing.
    useEffect(() => {
        const url = new URL(window.location.href);
        if (url.searchParams.get('tab') === activeTab) return;
        url.searchParams.set('tab', activeTab);
        window.history.replaceState(window.history.state, '', url);
        // Only on arrival; changeTab keeps it in step after that.
    }, []);
    // From a summary tile: open the tab and bring it into view.
    const openTab = (tab) => {
        changeTab(tab);
        const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        requestAnimationFrame(() => tabsRef.current?.scrollIntoView?.({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' }));
    };

    const { data: allPromotions = [] } = useQuery({
        queryKey: ['allPromotions'],
        queryFn: orEmpty('promotions', [])(() => firebase.firestore.collection('promotions').getDocs('sequence', 'asc')),
        enabled: isAdmin,
        staleTime: 1000 * 60 * 5,
    });
    // Counts and totals only; each tab loads its own records a page at a time when opened.
    const { data: stats = null } = useQuery({
        queryKey: [ADMIN_KEY, 'stats'],
        queryFn: orEmpty('admin stats', null)(() => firebase.entities.AdminStats.get()),
        enabled: isAdmin,
    });
    const { data: appSettings = null } = useQuery({
        queryKey: ['appSettings'],
        queryFn: orEmpty('app settings', {})(async () => (await firebase.entities.AppSettings.get()) || {}),
        enabled: isAdmin,
    });

    const promoIndex = usePromoRotation(allPromotions.length);

    const statValue = (value, format = (v) => v) => (stats ? format(value) : '–');
    const unreadCount = stats?.unreadMessages ?? 0;
    const pendingCount = (stats?.pendingListings ?? 0) + (stats?.pendingEdits ?? 0);
    const tabCounts = { pending: pendingCount, messages: unreadCount };

    // On a phone the tab bar scrolls sideways; keep the open tab in view (again once the counts
    // load, as their badges widen the tabs).
    useEffect(() => {
        const list = tabListRef.current;
        const active = list?.querySelector('[data-state="active"]');
        if (!list || !active) return;
        const left = active.offsetLeft;
        if (left < list.scrollLeft || left + active.offsetWidth > list.scrollLeft + list.clientWidth) {
            list.scrollLeft = left - 8;
        }
    }, [activeTab, user, stats]);

    if (!user) {
        return (
            <div className="min-h-screen flex items-center justify-center">
                <Loader2 className="w-8 h-8 animate-spin text-navy" />
            </div>
        );
    }

    const hasRibbon = allPromotions.length > 0;
    // The site header is 80px tall (h-20); the promotions ribbon, when showing, sits under it.
    const stickyTop = 80 + (hasRibbon ? ribbonHeight : 0);

    return (
        <div className="bg-brand-cream min-h-screen overflow-x-clip pb-24 md:pb-0">
            {/* Watermark */}
            <style>{`
                @media (min-width: 768px) {
                    .watermark-page {
                        top: -90px !important;
                    }
                }
            `}</style>
            <img
                src="/logo-web.webp"
                alt=""
                className="fixed left-0 pointer-events-none watermark-page"
                style={{
                    width: '1200px',
                    height: 'auto',
                    clipPath: 'polygon(0 0, 46% 0, 46% 100%, 0 100%)',
                    top: '60px',
                    zIndex: 5,
                    opacity: 0.35,
                    objectFit: 'contain'
                }}
            />

            {/* Advertising Ribbon */}
            {hasRibbon && (
                <div ref={ribbonRef} className="bg-brand-orange-dark text-white py-3 px-4 text-center shadow-lg fixed top-20 left-0 right-0 z-30 w-full">
                    <p className="text-sm sm:text-base font-semibold">
                        {allPromotions[promoIndex]?.message}
                    </p>
                </div>
            )}

            <div
                className="relative z-10 max-w-6xl mx-auto px-4 sm:px-6 pb-10"
                style={{ paddingTop: (hasRibbon ? ribbonHeight : 0) + 24 }}
            >
                <div className="flex items-center gap-3 mb-4 sm:mb-6">
                    <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-xl bg-navy flex items-center justify-center shrink-0">
                        <Shield className="w-5 h-5 sm:w-6 sm:h-6 text-white" aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                        <h1 className="text-xl sm:text-2xl font-bold text-navy">Admin Dashboard</h1>
                        <p className="text-sm sm:text-base text-slate-600">Manage listings and view analytics</p>
                    </div>
                </div>

                {/* At a glance: each number opens its tab. */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 mb-2 sm:mb-4">
                    <SummaryTile title="Pending Approval" value={statValue(pendingCount)} icon={Clock} alert={pendingCount > 0} onClick={() => openTab('pending')} />
                    <SummaryTile title="Unread Messages" value={statValue(unreadCount)} icon={Mail} alert={unreadCount > 0} onClick={() => openTab('messages')} />
                    <SummaryTile title="Active Listings" value={statValue(stats?.activeListings)} icon={Tag} onClick={() => { setListingsFilter('active'); openTab('listings'); }} />
                    <SummaryTile
                        title="Monthly Revenue"
                        value={statValue(stats?.monthlyRevenue, formatAud)}
                        sub={stats ? `Total ${formatAud(stats.totalRevenue)}` : null}
                        icon={TrendingUp}
                        onClick={() => { setPaymentsDateFilter('thisMonth'); openTab('payments'); }}
                    />
                </div>

                <Tabs value={activeTab} onValueChange={changeTab}>
                    {/* From tablet width up, stays on screen while scrolling, just under the site header
                        and ribbon. Not on phones, where the header and bottom bar already take room. */}
                    <div
                        ref={tabsRef}
                        className="md:sticky z-20 -mx-4 px-4 sm:-mx-6 sm:px-6 py-2 bg-brand-cream/95 backdrop-blur"
                        style={{ top: stickyTop, scrollMarginTop: stickyTop }}
                    >
                        <TabsList ref={tabListRef} className="relative h-auto bg-white border border-slate-200 shadow-sm rounded-xl p-1 w-full justify-start gap-1 overflow-x-auto md:flex-wrap md:overflow-visible">
                            {TAB_LIST.map(({ value, label, short, icon: Icon }) => (
                                <TabsTrigger
                                    key={value}
                                    value={value}
                                    className="h-11 sm:h-9 shrink-0 gap-1.5 rounded-lg px-3 text-sm text-slate-600 hover:text-navy data-[state=active]:bg-navy data-[state=active]:text-white data-[state=active]:shadow-sm"
                                >
                                    <Icon className="w-4 h-4" aria-hidden="true" />
                                    {short ? (
                                        <>
                                            <span className="hidden sm:inline">{label}</span>
                                            <span className="sm:hidden">{short}</span>
                                        </>
                                    ) : label}
                                    {tabCounts[value] > 0 && (
                                        <Badge className={`${TAB_BADGE_STYLES[value]} px-1.5 py-0 text-xs shadow-none`}>{tabCounts[value]}</Badge>
                                    )}
                                </TabsTrigger>
                            ))}
                        </TabsList>
                    </div>

                    <div className="mt-2">
                        <TabsContent value="pending" className="mt-0 space-y-4">
                            <ApprovalTab />
                        </TabsContent>
                        <TabsContent value="messages" className="mt-0 space-y-4">
                            <MessagesTab currentUserEmail={user.email} />
                        </TabsContent>
                        <TabsContent value="listings" className="mt-0 space-y-4">
                            <ListingsTab stats={stats} filter={listingsFilter} onFilterChange={setListingsFilter} />
                        </TabsContent>
                        <TabsContent value="users" className="mt-0 space-y-4">
                            <UsersTab currentUserEmail={user.email} />
                        </TabsContent>
                        <TabsContent value="payments" className="mt-0 space-y-4">
                            <PaymentsTab dateFilter={paymentsDateFilter} onDateFilterChange={setPaymentsDateFilter} />
                        </TabsContent>
                        <TabsContent value="analytics" className="mt-0 space-y-4">
                            <AnalyticsTab stats={stats} />
                        </TabsContent>
                        <TabsContent value="marketing" className="mt-0 space-y-4">
                            {activeTab === 'marketing' && (
                                <Suspense fallback={<div className="flex justify-center py-8"><Loader2 className="w-6 h-6 animate-spin text-navy" /></div>}>
                                    <MarketingTab />
                                </Suspense>
                            )}
                        </TabsContent>
                        <TabsContent value="settings" className="mt-0">
                            <Tabs defaultValue="promotions" className="space-y-3">
                                <TabsList className="h-auto bg-white border border-slate-200 rounded-xl p-1 max-w-full justify-start gap-1 overflow-x-auto">
                                    <TabsTrigger value="promotions" className={SETTINGS_TRIGGER}>Promotional Messages</TabsTrigger>
                                    <TabsTrigger value="free-periods" className={SETTINGS_TRIGGER}>Free Listing Periods</TabsTrigger>
                                    <TabsTrigger value="free-codes" className={SETTINGS_TRIGGER}>Free Listing Codes</TabsTrigger>
                                </TabsList>
                                <TabsContent value="promotions" className="mt-0">
                                    <PromotionsCard promotions={allPromotions} />
                                </TabsContent>
                                <TabsContent value="free-periods" className="mt-0">
                                    <FreeListingCard appSettings={appSettings} />
                                </TabsContent>
                                <TabsContent value="free-codes" className="mt-0">
                                    <FreeListingCodesCard />
                                </TabsContent>
                            </Tabs>
                        </TabsContent>
                    </div>
                </Tabs>
            </div>
        </div>
    );
}
