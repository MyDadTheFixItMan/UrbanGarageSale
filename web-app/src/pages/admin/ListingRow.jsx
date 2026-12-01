import React, { useRef } from 'react';
import { Tag, Check, X, Eye, Trash2, MapPin, Calendar } from 'lucide-react';
import { format, parseISO } from 'date-fns';
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { createPageUrl } from '../../utils';
import { AU_DATE } from '@/lib/format';
import { coverImage } from '@/lib/listings';
import { TAP } from './adminUi';

const statusConfig = {
    draft: { label: 'Draft', color: 'bg-slate-100 text-slate-700' },
    pending_approval: { label: 'Pending Admin Approval', color: 'bg-blue-100 text-blue-800' },
    active: { label: 'Listing Approved', color: 'bg-green-100 text-green-800' },
    completed: { label: 'Completed', color: 'bg-slate-100 text-slate-700' },
    rejected: { label: 'Rejected', color: 'bg-red-100 text-red-800' },
};

// Runs the handler once per click; repeat clicks within 500ms are ignored.
function useSingleClick(handler) {
    const busy = useRef(false);
    return (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (busy.current) return;
        busy.current = true;
        handler();
        setTimeout(() => { busy.current = false; }, 500);
    };
}

function stopAnd(handler) {
    return (e) => {
        e.preventDefault();
        e.stopPropagation();
        handler();
    };
}

// `adminTab` is the dashboard tab the row is on, so the listing page's back link returns there.
// `leading` goes before the photo (e.g. a select box).
export default function ListingRow({ listing, adminTab, overrideStatus = null, onApprove, onReject, onDelete, leading = null }) {
    const displayStatus = overrideStatus || listing.status;
    const canDecide = onApprove && onReject && listing.status === 'pending_approval';
    // On the Approval tab every row is pending, so the badge would only repeat itself.
    const showStatus = !(canDecide && adminTab === 'pending');
    const handleApprove = useSingleClick(() => onApprove(listing));
    const handleReject = useSingleClick(() => onReject(listing));
    const handleView = stopAnd(() => {
        const from = adminTab ? `&adminTab=${encodeURIComponent(adminTab)}` : '';
        window.location.href = createPageUrl(`ListingDetails?id=${listing.id}${from}`);
    });

    return (
        <div className="flex flex-col md:flex-row md:items-center gap-3 p-3 sm:p-4 bg-white rounded-xl border border-slate-200 hover:border-slate-300">
            <div className="flex items-start md:items-center gap-3 min-w-0 flex-1">
                {leading}
                <div className="w-14 h-14 rounded-lg bg-slate-100 overflow-hidden flex-shrink-0">
                    {coverImage(listing) ? (
                        <img
                            src={coverImage(listing)}
                            alt={listing.title}
                            className="w-full h-full object-cover"
                        />
                    ) : (
                        <div className="w-full h-full flex items-center justify-center">
                            <Tag className="w-5 h-5 text-slate-400" aria-hidden="true" />
                        </div>
                    )}
                </div>
                <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <h4 className="font-semibold text-navy break-words">{listing.title}</h4>
                        {showStatus && statusConfig[displayStatus] && (
                            <Badge variant="outline" className={`${statusConfig[displayStatus].color} border-transparent transition-none whitespace-nowrap`}>
                                {statusConfig[displayStatus].label}
                            </Badge>
                        )}
                    </div>
                    <p className="mt-0.5 flex items-start gap-1.5 text-sm text-slate-600 break-words">
                        <MapPin className="w-4 h-4 mt-0.5 shrink-0 text-slate-400" aria-hidden="true" />
                        <span>{listing.address} • {listing.suburb} {listing.postcode} {listing.state}</span>
                    </p>
                    <p className="flex items-start gap-1.5 text-sm text-slate-600 break-words">
                        <Calendar className="w-4 h-4 mt-0.5 shrink-0 text-slate-400" aria-hidden="true" />
                        <span>
                            {listing.start_date ? format(parseISO(listing.start_date), AU_DATE) : 'No date'}{listing.start_time && ` ${listing.start_time}`}{listing.end_time && ` - ${listing.end_time}`}
                        </span>
                    </p>
                </div>
            </div>
            <div className={`flex items-center gap-2 flex-shrink-0 ${canDecide ? "" : "justify-end"}`}>
                {canDecide && (
                    <>
                        <Button
                            size="sm"
                            className={`${TAP} flex-1 md:flex-none bg-green-700 hover:bg-green-800 text-white transition-none`}
                            onClick={handleApprove}
                            aria-label="Approve listing"
                        >
                            <Check className="w-4 h-4" aria-hidden="true" />
                            Approve
                        </Button>
                        <Button
                            size="sm"
                            variant="outline"
                            className={`${TAP} flex-1 md:flex-none text-red-700 border-red-200 hover:bg-red-50 hover:text-red-800 transition-none`}
                            onClick={handleReject}
                            aria-label="Reject listing"
                        >
                            <X className="w-4 h-4" aria-hidden="true" />
                            Reject
                        </Button>
                    </>
                )}
                {onDelete && (
                    <Button
                        size="sm"
                        variant="outline"
                        className={`${TAP} px-0 text-red-700 border-red-200 hover:bg-red-50 hover:text-red-800 transition-none`}
                        onClick={stopAnd(() => onDelete(listing))}
                        aria-label="Delete listing"
                        title="Delete listing"
                    >
                        <Trash2 className="w-4 h-4" aria-hidden="true" />
                    </Button>
                )}
                <Button
                    size="sm"
                    variant="outline"
                    className={`${TAP} px-0 text-navy transition-none`}
                    onClick={handleView}
                    aria-label="View listing details"
                    title="View listing details"
                >
                    <Eye className="w-4 h-4" aria-hidden="true" />
                </Button>
            </div>
        </div>
    );
}
