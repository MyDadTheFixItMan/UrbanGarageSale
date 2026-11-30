import React, { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Tag, Trash2 } from 'lucide-react';
import { toast } from "sonner";
import { firebase } from '@/api/firebaseClient';
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import ListingRow from './ListingRow';
import ConfirmDeleteDialog from './ConfirmDialog';
import { ADMIN_KEY, usePagedQuery, LoadMoreButton, ListLoading } from './usePagedQuery';
import { TabHeader, FilterPills, EmptyState } from './adminUi';

const FILTER_OPTIONS = [['all', 'All Listings'], ['active', 'Active'], ['draft', 'Drafts'], ['past', 'Past']];

// Filter -> listing status queried (past listings are marked completed by the expireListings job),
// and the stats total shown for it.
const FILTERS = {
    all: { status: undefined, total: 'totalListings' },
    active: { status: 'active', total: 'activeListings' },
    draft: { status: 'draft', total: 'draftListings' },
    past: { status: 'completed', total: 'completedListings' },
};

// `filter`/`onFilterChange` let the dashboard open the tab on a filter (e.g. from its Active
// Listings tile); without them the tab keeps its own.
export default function ListingsTab({ stats, filter: shownFilter, onFilterChange }) {
    const queryClient = useQueryClient();
    const [ownFilter, setOwnFilter] = useState('all');
    const filter = shownFilter ?? ownFilter;
    const setFilter = onFilterChange ?? setOwnFilter;
    const [selectedPast, setSelectedPast] = useState([]);
    // A selection only applies to the Past list it was made on (the filter can also change from
    // the dashboard's tiles).
    useEffect(() => { setSelectedPast([]); }, [filter]);
    const [listingToDelete, setListingToDelete] = useState(null);
    const { status, total } = FILTERS[filter];
    const paged = usePagedQuery(['listings', filter], (cursor) => firebase.entities.GarageSale.page({ status, cursor }));

    const deleteListingMutation = useMutation({
        mutationFn: (listingId) => firebase.entities.GarageSale.delete(listingId),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: [ADMIN_KEY] });
            setListingToDelete(null);
            toast.success('Listing deleted successfully');
        },
        onError: (error) => {
            toast.error('Failed to delete listing: ' + error.message);
        },
    });

    const deleteListingsMutation = useMutation({
        mutationFn: (listingIds) => Promise.all(listingIds.map((id) => firebase.entities.GarageSale.delete(id))),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: [ADMIN_KEY] });
            setSelectedPast([]);
            toast.success('Listings deleted');
        },
        onError: () => {
            toast.error('Failed to delete listings');
        },
    });

    const displayListings = paged.items;
    const isPast = filter === 'past';

    const toggleSelected = (id, checked) => {
        setSelectedPast((prev) => (checked ? [...prev, id] : prev.filter((x) => x !== id)));
    };

    return (
        <Card>
            <TabHeader icon={Tag} title="All Listings" count={stats ? stats[total] : displayListings.length}>
                <FilterPills
                    label="Filter listings"
                    value={filter}
                    onChange={(value) => { setFilter(value); setSelectedPast([]); }}
                    options={FILTER_OPTIONS}
                />
                {isPast && selectedPast.length > 0 && (
                    <Button
                        size="sm"
                        variant="destructive"
                        className="h-11 sm:h-9 bg-red-600 hover:bg-red-700"
                        onClick={() => {
                            if (confirm(`Delete ${selectedPast.length} listing(s)?`)) {
                                deleteListingsMutation.mutate(selectedPast);
                            }
                        }}
                    >
                        <Trash2 className="w-4 h-4" />
                        Delete ({selectedPast.length})
                    </Button>
                )}
            </TabHeader>
            <CardContent className="p-3 sm:p-5">
                {paged.isLoading ? (
                    <ListLoading />
                ) : displayListings.length === 0 ? (
                    <EmptyState icon={Tag}>No listings found</EmptyState>
                ) : (
                    <div className="space-y-2">
                        {displayListings.map((listing) => (
                            <ListingRow
                                key={listing.id}
                                listing={listing}
                                adminTab="listings"
                                onDelete={setListingToDelete}
                                overrideStatus={isPast ? 'completed' : null}
                                leading={isPast && (
                                    <label className="-m-2 flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center self-center">
                                        <input
                                            type="checkbox"
                                            aria-label={`Select ${listing.title}`}
                                            checked={selectedPast.includes(listing.id)}
                                            onChange={(e) => toggleSelected(listing.id, e.target.checked)}
                                            className="w-5 h-5 rounded border-slate-300 accent-navy"
                                        />
                                    </label>
                                )}
                            />
                        ))}
                        <LoadMoreButton paged={paged} />
                    </div>
                )}
            </CardContent>

            <ConfirmDeleteDialog
                open={!!listingToDelete}
                onClose={() => setListingToDelete(null)}
                title="Delete Listing"
                description="Permanently remove this listing from the system"
                itemName={listingToDelete?.title}
                onConfirm={() => deleteListingMutation.mutate(listingToDelete.id)}
                pending={deleteListingMutation.isPending}
            />
        </Card>
    );
}
