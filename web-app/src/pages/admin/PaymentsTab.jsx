import React, { useMemo, useState } from 'react';
import { DollarSign } from 'lucide-react';
import { format } from 'date-fns';
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { firebase } from '@/api/firebaseClient';
import { formatAud, AU_DATE } from '@/lib/format';
import { toDate, matchPayments, filterPayments, paymentListingValues, paymentsSince } from './adminStats';
import { usePagedQuery, LoadMoreButton, ListLoading } from './usePagedQuery';
import { TabHeader, EmptyState } from './adminUi';

// One page of payments, plus just the listings and payers those payments refer to.
async function fetchPaymentsPage(since, cursor) {
    const page = await firebase.entities.Payment.page({ since, cursor });
    const [listings, users] = await Promise.all([
        firebase.entities.GarageSale.getByIds(page.items.map((p) => p.garage_sale_id)),
        firebase.entities.User.getByIds(page.items.map((p) => p.user_id)),
    ]);
    return { ...page, matched: matchPayments(page.items, listings, users) };
}

function FilterSelect({ label, value, onChange, children }) {
    return (
        <div>
            <p className="text-xs font-medium text-slate-600">{label}</p>
            <Select value={value} onValueChange={onChange}>
                <SelectTrigger className="mt-1 h-11 sm:h-9 bg-white" aria-label={label}>
                    <SelectValue />
                </SelectTrigger>
                <SelectContent>{children}</SelectContent>
            </Select>
        </div>
    );
}

// One payment as a row: amount, listing and payer; then date, place and status.
function PaymentCard({ payment, sale, payer }) {
    const paidAt = toDate(payment.created_at);
    const completed = payment.status === 'completed';
    return (
        <li className="p-3 sm:p-4 hover:bg-slate-50">
            <div className="grid grid-cols-2 gap-x-4 gap-y-2 md:grid-cols-[minmax(0,1fr)_8rem_8rem_6rem] md:items-center">
                <div className="col-span-2 md:col-span-1 min-w-0">
                    <div className="flex items-baseline justify-between gap-2 md:justify-start">
                        <p className="text-lg font-bold text-navy">{formatAud(payment.amount)}</p>
                        <Badge
                            variant="outline"
                            className={`md:hidden border-transparent ${completed ? 'bg-green-100 text-green-800' : 'bg-amber-100 text-amber-900'}`}
                        >
                            {payment.status}
                        </Badge>
                    </div>
                    <p className="text-sm font-medium text-slate-800 truncate">{sale?.title || 'Unknown Listing'}</p>
                    <p className="text-sm text-slate-600 truncate">{payer?.full_name || payment.user_email}</p>
                </div>
                <div className="text-sm">
                    <p className="text-xs font-medium text-slate-600">Date Paid</p>
                    <p className="text-slate-800">{paidAt ? format(paidAt, AU_DATE) : 'N/A'}</p>
                    <p className="text-xs text-slate-600">{paidAt ? format(paidAt, 'h:mm a') : 'N/A'}</p>
                </div>
                <div className="text-sm">
                    <p className="text-xs font-medium text-slate-600">Location</p>
                    <p className="text-slate-800 truncate">{sale?.suburb || 'N/A'}</p>
                    <p className="text-xs text-slate-600">{sale?.state || 'N/A'}</p>
                </div>
                <div className="hidden md:block md:text-right">
                    <Badge
                        variant="outline"
                        className={`border-transparent ${completed ? 'bg-green-100 text-green-800' : 'bg-amber-100 text-amber-900'}`}
                    >
                        {payment.status}
                    </Badge>
                </div>
            </div>
            <p className="mt-2 text-xs text-slate-600 break-all">
                {payment.payment_method === 'free_code'
                    ? `Free listing code: ${payment.free_listing_code}`
                    : `Transaction ID: ${payment.transaction_id ?? ''}`}
            </p>
        </li>
    );
}

// `dateFilter`/`onDateFilterChange` let the dashboard open the tab on a date range (e.g. from its
// Monthly Revenue tile); without them the tab keeps its own.
export default function PaymentsTab({ dateFilter: shownDateFilter, onDateFilterChange } = {}) {
    const [ownDateFilter, setOwnDateFilter] = useState('all');
    const dateFilter = shownDateFilter ?? ownDateFilter;
    const setDateFilter = onDateFilterChange ?? setOwnDateFilter;
    const [suburbFilter, setSuburbFilter] = useState('all');
    const [stateFilter, setStateFilter] = useState('all');

    // The date filter runs in the query; suburb/state depend on each payment's listing, so they
    // filter the payments loaded so far.
    const paged = usePagedQuery(['payments', dateFilter], (cursor) =>
        fetchPaymentsPage(paymentsSince(dateFilter), cursor));
    const payments = paged.items;
    const matched = useMemo(() => Object.assign({}, ...paged.pages.map((page) => page.matched)), [paged.pages]);
    const visible = filterPayments(payments, matched, { suburb: suburbFilter, state: stateFilter });

    return (
        <Card>
            <TabHeader icon={DollarSign} title="Payment History" />
            <CardContent className="p-3 sm:p-5 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <FilterSelect label="Date Paid" value={dateFilter} onChange={setDateFilter}>
                        <SelectItem value="all">All Dates</SelectItem>
                        <SelectItem value="today">Today</SelectItem>
                        <SelectItem value="thisMonth">This Month</SelectItem>
                        <SelectItem value="week">Last 7 Days</SelectItem>
                        <SelectItem value="month">Last 30 Days</SelectItem>
                    </FilterSelect>
                    <FilterSelect label="Suburb" value={suburbFilter} onChange={setSuburbFilter}>
                        <SelectItem value="all">All Suburbs</SelectItem>
                        {paymentListingValues(payments, matched, 'suburb').map((suburb) => (
                            <SelectItem key={suburb} value={suburb}>{suburb}</SelectItem>
                        ))}
                    </FilterSelect>
                    <FilterSelect label="State" value={stateFilter} onChange={setStateFilter}>
                        <SelectItem value="all">All States</SelectItem>
                        {paymentListingValues(payments, matched, 'state').map((state) => (
                            <SelectItem key={state} value={state}>{state}</SelectItem>
                        ))}
                    </FilterSelect>
                </div>

                {paged.isLoading ? (
                    <ListLoading />
                ) : payments.length === 0 ? (
                    <EmptyState icon={DollarSign}>No payments found</EmptyState>
                ) : (
                    <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
                        {visible.map((payment) => (
                            <PaymentCard
                                key={payment.id}
                                payment={payment}
                                sale={matched[payment.id]?.sale}
                                payer={matched[payment.id]?.user}
                            />
                        ))}
                    </ul>
                )}
                <LoadMoreButton paged={paged} />
            </CardContent>
        </Card>
    );
}
