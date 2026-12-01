import React from 'react';
import { Check, X, MapPin } from 'lucide-react';
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SALE_TYPES } from '../createListing/listingForm';
import { TAP } from './adminUi';

const saleTypeLabel = (type) => SALE_TYPES.find(([value]) => value === type)?.[1] || type;

function Change({ label, from, to }) {
    return (
        <div className="text-sm grid gap-1 sm:grid-cols-[8rem_1fr] sm:gap-3">
            <p className="font-medium text-slate-700">{label}</p>
            <div className="space-y-1 min-w-0">
                <p className="rounded-md bg-red-50 px-2 py-1 text-slate-600 line-through whitespace-pre-line break-words">{from || 'None'}</p>
                <p className="rounded-md bg-green-50 px-2 py-1 text-navy whitespace-pre-line break-words">{to || 'None'}</p>
            </div>
        </div>
    );
}

function Photos({ label, photos = [] }) {
    const shown = photos.filter(Boolean);
    return (
        <div>
            <p className="text-xs font-medium text-slate-600 mb-1">{label}</p>
            <div className="flex flex-wrap gap-2">
                {shown.length === 0 && <p className="text-sm text-slate-600">No photos</p>}
                {shown.map((photo) => (
                    <img key={photo} src={photo} alt="" className="w-16 h-16 rounded object-cover" />
                ))}
            </div>
        </div>
    );
}

// A seller's proposed changes to a live listing, shown against what buyers see now.
export default function ListingEditRow({ listing, edit, onApprove, onRefuse, pending }) {
    const changed = (field) => JSON.stringify(listing[field] ?? []) !== JSON.stringify(edit[field] ?? []);
    const photosChanged = changed('photos');
    // Thumbnails are the pictures on listing cards, so a change to them alone must show here too.
    const thumbnailsChanged = changed('thumbnails');

    return (
        <div className="bg-white rounded-xl border border-slate-200 p-3 sm:p-4 space-y-3">
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <h4 className="font-semibold text-navy break-words">{listing.title}</h4>
                        <Badge variant="outline" className="bg-amber-100 text-amber-900 border-transparent transition-none whitespace-nowrap">Edited</Badge>
                    </div>
                    <p className="mt-0.5 flex items-start gap-1.5 text-sm text-slate-600 break-words">
                        <MapPin className="w-4 h-4 mt-0.5 shrink-0 text-slate-400" aria-hidden="true" />
                        <span>{listing.address} • {listing.suburb} {listing.postcode} {listing.state}</span>
                    </p>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                    <Button
                        size="sm"
                        className={`${TAP} flex-1 md:flex-none bg-green-700 hover:bg-green-800 text-white transition-none`}
                        onClick={() => onApprove(edit)}
                        disabled={pending}
                        aria-label="Approve changes"
                    >
                        <Check className="w-4 h-4" aria-hidden="true" />
                        Approve
                    </Button>
                    <Button
                        size="sm"
                        variant="outline"
                        className={`${TAP} flex-1 md:flex-none text-red-700 border-red-200 hover:bg-red-50 hover:text-red-800 transition-none`}
                        onClick={() => onRefuse(edit)}
                        disabled={pending}
                        aria-label="Refuse changes"
                    >
                        <X className="w-4 h-4" aria-hidden="true" />
                        Refuse
                    </Button>
                </div>
            </div>

            <div className="space-y-3 border-t border-slate-100 pt-3">
                {listing.title !== edit.title && <Change label="Title" from={listing.title} to={edit.title} />}
                {(listing.description ?? '') !== (edit.description ?? '') && (
                    <Change label="Description" from={listing.description} to={edit.description} />
                )}
                {listing.sale_type !== edit.sale_type && (
                    <Change label="Sale type" from={saleTypeLabel(listing.sale_type)} to={saleTypeLabel(edit.sale_type)} />
                )}
                {photosChanged && (
                    <div className="text-sm space-y-2">
                        <p className="font-medium text-slate-700">Photos</p>
                        <Photos label="Now" photos={listing.photos} />
                        <Photos label="Proposed" photos={edit.photos} />
                    </div>
                )}
                {thumbnailsChanged && (
                    <div className="text-sm space-y-2">
                        <p className="font-medium text-slate-700">Card pictures (thumbnails)</p>
                        <Photos label="Now" photos={listing.thumbnails} />
                        <Photos label="Proposed" photos={edit.thumbnails} />
                    </div>
                )}
            </div>
        </div>
    );
}
