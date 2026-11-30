import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BarChart3 } from 'lucide-react';
import { firebase } from '@/api/firebaseClient';
import { AU_STATES } from '@/api/firebase/entities';
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { ADMIN_KEY } from './usePagedQuery';

// Brand colours for the charts (navy for users, teal for listings).
const USERS_COLOUR = '#1e3a5f';
const LISTINGS_COLOUR = '#0d9488';
const AXIS = { fontSize: 12, fill: '#475569' };

function SummaryStat({ value, label }) {
    return (
        <div className="text-center p-3 sm:p-4 bg-slate-50 rounded-xl">
            <p className="text-2xl font-bold text-navy">{value ?? '–'}</p>
            <p className="text-sm text-slate-600">{label}</p>
        </div>
    );
}

// Charts and totals come from the dashboard's aggregate stats; postcodes are counted server-side.
export default function AnalyticsTab({ stats }) {
    const [selectedState, setSelectedState] = useState('all');
    const state = selectedState === 'all' ? null : selectedState;
    const { data: postcodes = [] } = useQuery({
        queryKey: [ADMIN_KEY, 'postcodes', selectedState],
        queryFn: () => firebase.entities.AdminStats.topPostcodes(state),
        staleTime: 1000 * 60 * 5,
    });

    const byState = (stats?.byState ?? []).filter((s) => s.users > 0 || s.listings > 0);
    const statesCovered = stats ? stats.byState.filter((s) => s.listings > 0).length : null;

    return (
        <>
            <Card>
                <CardHeader className="p-4 sm:p-5 pb-0 sm:pb-0">
                    <CardTitle className="text-lg text-navy">Summary Statistics</CardTitle>
                </CardHeader>
                <CardContent className="p-4 sm:p-5">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        <SummaryStat value={stats?.totalListings} label="Total Listings" />
                        <SummaryStat value={stats?.activeListings} label="Active" />
                        <SummaryStat value={stats?.completedListings} label="Completed" />
                        <SummaryStat value={statesCovered} label="States Covered" />
                    </div>
                </CardContent>
            </Card>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <Card>
                    <CardHeader className="p-4 sm:p-5">
                        <CardTitle className="flex items-center gap-2 text-lg text-navy">
                            <BarChart3 className="w-5 h-5" aria-hidden="true" />
                            Users & Listings by State
                        </CardTitle>
                        <div className="flex gap-4 text-sm">
                            <div className="flex items-center gap-2">
                                <div className="w-3 h-3 rounded" style={{ background: USERS_COLOUR }} />
                                <span className="text-slate-600">Users ({stats?.totalUsers ?? '–'})</span>
                            </div>
                            <div className="flex items-center gap-2">
                                <div className="w-3 h-3 rounded" style={{ background: LISTINGS_COLOUR }} />
                                <span className="text-slate-600">Listings ({stats?.totalListings ?? '–'})</span>
                            </div>
                        </div>
                    </CardHeader>
                    <CardContent className="p-2 sm:p-5 pt-0 sm:pt-0">
                        <div className="h-64 sm:h-72">
                            <ResponsiveContainer width="100%" height="100%">
                                <BarChart data={byState} margin={{ left: -16, right: 8 }}>
                                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                                    <XAxis dataKey="state" tick={AXIS} />
                                    <YAxis tick={AXIS} allowDecimals={false} />
                                    <Tooltip />
                                    <Bar dataKey="users" fill={USERS_COLOUR} name="Users" radius={[4, 4, 0, 0]} />
                                    <Bar dataKey="listings" fill={LISTINGS_COLOUR} name="Listings" radius={[4, 4, 0, 0]} />
                                </BarChart>
                            </ResponsiveContainer>
                        </div>
                    </CardContent>
                </Card>

                <Card>
                    <CardHeader className="p-4 sm:p-5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <CardTitle className="flex items-center gap-2 text-lg text-navy">
                                <BarChart3 className="w-5 h-5" aria-hidden="true" />
                                Top Postcodes
                            </CardTitle>
                            <Select value={selectedState} onValueChange={setSelectedState}>
                                <SelectTrigger className="h-11 sm:h-9 w-36 bg-white" aria-label="Filter postcodes by state">
                                    <SelectValue placeholder="All States" />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="all">All States</SelectItem>
                                    {AU_STATES.map((s) => (
                                        <SelectItem key={s} value={s}>{s}</SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                    </CardHeader>
                    <CardContent className="p-2 sm:p-5 pt-0 sm:pt-0">
                        <div className="h-64 sm:h-72">
                            <ResponsiveContainer width="100%" height="100%">
                                <BarChart data={postcodes} margin={{ left: -16, right: 8 }}>
                                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                                    <XAxis dataKey="name" tick={AXIS} />
                                    <YAxis tick={AXIS} allowDecimals={false} />
                                    <Tooltip />
                                    <Bar dataKey="count" fill={LISTINGS_COLOUR} name="Listings" radius={[4, 4, 0, 0]} />
                                </BarChart>
                            </ResponsiveContainer>
                        </div>
                    </CardContent>
                </Card>
            </div>
        </>
    );
}
