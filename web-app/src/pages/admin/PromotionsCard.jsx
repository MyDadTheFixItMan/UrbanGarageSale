import React, { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2, Settings, Trash2, ArrowUp, ArrowDown, Pencil, Plus } from 'lucide-react';
import { toast } from "sonner";
import { firebase } from '@/api/firebaseClient';
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { nextPromoSequence, reorderPromotions } from './adminStats';
import { TabHeader, TAP } from './adminUi';

const promotionsCollection = () => firebase.firestore.collection('promotions');

export default function PromotionsCard({ promotions }) {
    const queryClient = useQueryClient();
    const [draft, setDraft] = useState('');
    const [editingId, setEditingId] = useState(null);
    const [showForm, setShowForm] = useState(false);

    const refresh = () => queryClient.invalidateQueries({ queryKey: ['allPromotions'] });

    const closeForm = () => {
        setShowForm(false);
        setDraft('');
        setEditingId(null);
    };

    const saveMutation = useMutation({
        mutationFn: async (message) => {
            if (editingId) {
                await promotionsCollection().doc(editingId).set({ message }, { merge: true });
            } else {
                await promotionsCollection().add({ message, sequence: nextPromoSequence(promotions) });
            }
        },
        onSuccess: () => {
            refresh();
            closeForm();
            toast.success('Promotional message saved!');
        },
        onError: (error) => {
            toast.error(`Failed to save message: ${error.message}`);
        },
    });

    const deleteMutation = useMutation({
        mutationFn: (promoId) => promotionsCollection().doc(promoId).delete(),
        onSuccess: () => {
            refresh();
            toast.success('Promotional message deleted');
        },
    });

    const reorderMutation = useMutation({
        mutationFn: ({ index, direction }) => Promise.all(
            reorderPromotions(promotions, index, direction).map(({ id, sequence }) =>
                promotionsCollection().doc(id).set({ sequence }, { merge: true })
            )
        ),
        onSuccess: refresh,
    });

    const startEditing = (promo) => {
        setDraft(promo?.message || '');
        setEditingId(promo?.id || null);
        setShowForm(true);
    };

    return (
        <Card>
            <TabHeader icon={Settings} title="Promotional Messages (Rotating every 10 seconds)" />
            <CardContent className="p-4 sm:p-5 space-y-4">
                {promotions.length > 0 && (
                    <div className="space-y-2">
                        <p className="text-sm font-medium text-slate-700">Active Messages:</p>
                        {promotions.map((promo, index) => (
                            <div key={promo.id} className="p-3 bg-orange-50 rounded-lg border border-orange-200">
                                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                                    <div className="flex items-start gap-2 min-w-0 flex-1">
                                        <span className="inline-flex items-center justify-center w-6 h-6 shrink-0 rounded-full bg-navy text-white text-xs font-bold">
                                            {index + 1}
                                        </span>
                                        <p className="text-sm text-slate-800 break-words">{promo.message}</p>
                                    </div>
                                    <div className="flex gap-1 shrink-0 self-end sm:self-auto">
                                        {index > 0 && (
                                            <Button
                                                onClick={() => reorderMutation.mutate({ index, direction: -1 })}
                                                disabled={reorderMutation.isPending}
                                                variant="ghost"
                                                size="sm"
                                                className={`${TAP} p-0`}
                                                title="Move up"
                                                aria-label="Move up"
                                            >
                                                <ArrowUp className="w-4 h-4" />
                                            </Button>
                                        )}
                                        {index < promotions.length - 1 && (
                                            <Button
                                                onClick={() => reorderMutation.mutate({ index, direction: 1 })}
                                                disabled={reorderMutation.isPending}
                                                variant="ghost"
                                                size="sm"
                                                className={`${TAP} p-0`}
                                                title="Move down"
                                                aria-label="Move down"
                                            >
                                                <ArrowDown className="w-4 h-4" />
                                            </Button>
                                        )}
                                        <Button
                                            onClick={() => startEditing(promo)}
                                            variant="outline"
                                            size="sm"
                                            className="h-11 sm:h-9 px-3 bg-white"
                                        >
                                            <Pencil className="w-4 h-4" aria-hidden="true" />
                                            Edit
                                        </Button>
                                        <Button
                                            onClick={() => deleteMutation.mutate(promo.id)}
                                            disabled={deleteMutation.isPending}
                                            variant="ghost"
                                            size="sm"
                                            className={`${TAP} p-0 text-red-700 hover:bg-red-50 hover:text-red-800`}
                                            title="Delete"
                                            aria-label="Delete"
                                        >
                                            {deleteMutation.isPending ? (
                                                <Loader2 className="w-4 h-4 animate-spin" />
                                            ) : (
                                                <Trash2 className="w-4 h-4" />
                                            )}
                                        </Button>
                                    </div>
                                </div>
                            </div>
                        ))}
                    </div>
                )}

                {showForm ? (
                    <div className="space-y-3 p-4 bg-slate-50 rounded-xl border border-slate-200">
                        <div>
                            <label htmlFor="promo-message" className="block text-sm font-medium text-slate-700 mb-2">
                                {editingId ? 'Edit Message' : 'New Promotional Message'}
                            </label>
                            <Textarea
                                id="promo-message"
                                value={draft}
                                onChange={(e) => setDraft(e.target.value)}
                                placeholder="E.g., 🎉 List your garage sale and reach hundreds of local buyers!"
                                className="min-h-[80px]"
                            />
                            <p className="text-xs text-slate-600 mt-1">
                                This message will rotate on the homepage every 10 seconds
                            </p>
                        </div>
                        <div className="flex gap-2">
                            <Button
                                onClick={() => saveMutation.mutate(draft)}
                                disabled={saveMutation.isPending || !draft.trim()}
                                className="h-11 sm:h-9 bg-navy hover:bg-navy-dark"
                            >
                                {saveMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
                                {editingId ? 'Update' : 'Add'} Message
                            </Button>
                            <Button onClick={closeForm} variant="outline" className="h-11 sm:h-9">
                                Cancel
                            </Button>
                        </div>
                    </div>
                ) : (
                    <Button onClick={() => startEditing(null)} className="h-11 bg-navy hover:bg-navy-dark w-full sm:w-auto">
                        <Plus className="w-4 h-4" aria-hidden="true" />
                        Add Promotional Message
                    </Button>
                )}
            </CardContent>
        </Card>
    );
}
