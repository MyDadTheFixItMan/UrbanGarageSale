import React from 'react';
import { Link } from 'react-router-dom';
import { format, parseISO } from 'date-fns';
import { Trash2, Eye, Pencil, Printer, Share2, Tag } from 'lucide-react';
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
    AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { formatAud, AU_DATE } from '@/lib/format';
import { LISTING_FEE_AUD } from '@/lib/pricing';
import { createPageUrl } from '../../utils';
import { listingActions } from './profileListings';
import { coverImage } from '@/lib/listings';
import ListingPlaceholder from '@/components/listings/ListingPlaceholder';
import PrintSaleTagsDialog from '@/components/listings/PrintSaleTagsDialog';
import { listingPath } from '@/lib/seo/site';
import { paidListingsHidden } from '@/lib/nativeApp';

const statusConfig = {
    draft: { label: 'Draft', color: 'bg-slate-100 text-slate-700' },
    pending_approval: { label: 'Pending Admin Approval', color: 'bg-blue-100 text-blue-700' },
    active: { label: 'Listing Approved', color: 'bg-green-100 text-green-700' },
    completed: { label: 'Completed', color: 'bg-slate-100 text-slate-700' },
    rejected: { label: 'Rejected', color: 'bg-red-100 text-red-700' },
};

export default function ProfileListingCard({ listing, edit, onDelete, onPrint, onShare }) {
    const status = statusConfig[listing.status] || statusConfig.draft;
    const actions = listingActions(listing);

    return (
        <div className="bg-white rounded-lg border border-slate-200 overflow-hidden hover:shadow-lg transition-all duration-300">
            <div className="w-full aspect-video bg-slate-100 overflow-hidden rounded-t-lg">
                {coverImage(listing) ? (
                    <img src={coverImage(listing)} alt={listing.title} className="w-full h-full object-cover" />
                ) : (
                    <ListingPlaceholder saleType={listing.sale_type} />
                )}
            </div>

            <div className="p-5">
                <div className="mb-3">
                    <Badge className={`${status.color} rounded-full text-xs font-medium px-3 py-1`}>
                        {status.label}
                    </Badge>
                </div>

                <h3 className="font-bold text-[20px] text-slate-900 mb-2 line-clamp-2">{listing.title}</h3>

                <p className="text-sm font-medium text-slate-600 mb-2">
                    📅 {listing.start_date ? format(parseISO(listing.start_date), AU_DATE) : 'No date'}
                    {listing.start_time && ` — ${listing.start_time}`}{listing.end_time && ` to ${listing.end_time}`}
                </p>

                <p className="text-sm text-slate-500 mb-4">
                    📍 {listing.address && listing.suburb ? `${listing.address}, ${listing.suburb}` : listing.address || 'No address'}
                </p>

                {listing.status === 'rejected' && listing.rejection_reason && (
                    <div className="text-sm text-red-700 bg-red-50 rounded-lg p-3 mb-4">
                        <p className="font-medium mb-1">Why it wasn't approved</p>
                        <p className="whitespace-pre-line break-words">{listing.rejection_reason}</p>
                    </div>
                )}

                {edit?.status === 'pending' && (
                    <div className="text-sm text-blue-700 bg-blue-50 rounded-lg p-3 mb-4">
                        <p className="font-medium mb-1">Changes waiting for approval</p>
                        <p>Buyers see your listing as it is now until they're approved.</p>
                    </div>
                )}

                {edit?.status === 'refused' && (
                    <div className="text-sm text-red-700 bg-red-50 rounded-lg p-3 mb-4">
                        <p className="font-medium mb-1">Your changes weren't approved</p>
                        <p className="whitespace-pre-line break-words">{edit.refusal_reason}</p>
                        <p className="mt-1">Your listing is still live as it was.</p>
                    </div>
                )}

                {actions.share && onShare && (
                    <Button
                        size="sm"
                        className="w-full h-9 mb-3 text-sm font-medium bg-navy hover:bg-navy-dark"
                        onClick={() => onShare(listing)}
                    >
                        <Share2 className="w-4 h-4 mr-1.5" />
                        Share your sale
                    </Button>
                )}

                {actions.print && (
                    <Button
                        size="sm"
                        variant="outline"
                        className="w-full h-9 mb-3 text-sm font-medium"
                        onClick={() => onPrint(listing)}
                    >
                        <Printer className="w-4 h-4 mr-1.5" />
                        Print sale poster
                    </Button>
                )}

                {actions.print && (
                    <PrintSaleTagsDialog>
                        <Button size="sm" variant="outline" className="w-full h-9 mb-3 text-sm font-medium">
                            <Tag className="w-4 h-4 mr-1.5" />
                            Print sale tags
                        </Button>
                    </PrintSaleTagsDialog>
                )}

                <div className="flex gap-3">
                    {actions.view && (
                        <Link to={listingPath(listing)} className="flex-1">
                            <Button size="sm" variant="outline" className="w-full h-9 text-sm font-medium">
                                <Eye className="w-4 h-4 mr-1.5" />
                                View
                            </Button>
                        </Link>
                    )}

                    {actions.edit && (
                        <Link to={createPageUrl(`CreateListing?edit=${listing.id}`)} className="flex-1">
                            <Button size="sm" variant="outline" className="w-full h-9 text-sm font-medium">
                                <Pencil className="w-4 h-4 mr-1.5" />
                                Edit
                            </Button>
                        </Link>
                    )}

                    {actions.pay && (
                        <Link to={createPageUrl(`Payment?id=${listing.id}`)} className="flex-1">
                            <Button size="sm" className="w-full h-9 text-sm font-medium bg-navy hover:bg-navy-dark">
                                {/* The iPhone app with paid listings switched off: codes only. */}
                                {paidListingsHidden() ? 'Use a code' : `Pay ${formatAud(LISTING_FEE_AUD)}`}
                            </Button>
                        </Link>
                    )}

                    <AlertDialog>
                        <AlertDialogTrigger asChild>
                            <Button size="sm" variant="ghost" className="h-9 px-2 text-slate-400 hover:text-red-600 hover:bg-red-50" title="Delete listing" aria-label="Delete listing">
                                <Trash2 className="w-4 h-4" />
                            </Button>
                        </AlertDialogTrigger>
                        <AlertDialogContent>
                            <AlertDialogHeader>
                                <AlertDialogTitle>Delete Listing?</AlertDialogTitle>
                                <AlertDialogDescription>
                                    This action cannot be undone. This will permanently delete your listing.
                                </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                                <AlertDialogCancel>Cancel</AlertDialogCancel>
                                <AlertDialogAction onClick={() => onDelete(listing.id)} className="bg-red-500 hover:bg-red-600">
                                    Delete
                                </AlertDialogAction>
                            </AlertDialogFooter>
                        </AlertDialogContent>
                    </AlertDialog>
                </div>
            </div>
        </div>
    );
}
