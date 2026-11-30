import React, { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2, Trash2, Mail, Reply } from 'lucide-react';
import { toast } from "sonner";
import { format } from 'date-fns';
import { firebase } from '@/api/firebaseClient';
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { AU_DATE_TIME } from '@/lib/format';
import { toDate, filterMessages } from './adminStats';
import { ADMIN_KEY, usePagedQuery, LoadMoreButton, ListLoading } from './usePagedQuery';
import { TabHeader, FilterPills, EmptyState, TAP } from './adminUi';

const FILTER_OPTIONS = [['all', 'All Messages'], ['waiting', 'Waiting for Response'], ['closed', 'Closed (Responded)']];

const EMPTY_TEXT = {
    all: 'No contact messages yet',
    waiting: 'No messages waiting for response',
    closed: 'No messages with responses',
};

function formatWhen(value) {
    const date = toDate(value);
    return date ? format(date, AU_DATE_TIME) : '';
}

function useMessageMutations(currentUserEmail, onResponded) {
    const queryClient = useQueryClient();
    const refresh = () => queryClient.invalidateQueries({ queryKey: [ADMIN_KEY] });

    const updateStatus = useMutation({
        mutationFn: ({ messageId, status }) => firebase.entities.ContactMessage.update(messageId, { status }),
        onSuccess: () => {
            refresh();
            toast.success('Message status updated');
        },
        onError: () => toast.error('Failed to update message status'),
    });

    const remove = useMutation({
        mutationFn: (messageId) => firebase.entities.ContactMessage.delete(messageId),
        onSuccess: () => {
            refresh();
            toast.success('Message deleted');
        },
        onError: () => toast.error('Failed to delete message'),
    });

    const respond = useMutation({
        mutationFn: async ({ message, response }) => {
            await firebase.entities.ContactMessage.update(message.id, {
                response,
                response_by: currentUserEmail,
                response_at: new Date()
            });
            // The response is saved even if the email notification fails.
            try {
                await firebase.functions.invoke('sendContactResponseEmail', {
                    userEmail: message.email,
                    userName: message.name,
                    originalMessage: message.message,
                    responseMessage: response
                });
            } catch (error) {
                console.error('Failed to send email:', error);
            }
        },
        onSuccess: (_, { message }) => {
            refresh();
            onResponded(message.id);
            toast.success('Response sent and email notification queued');
        },
        onError: () => toast.error('Failed to send response'),
    });

    return { updateStatus, remove, respond };
}

export default function MessagesTab({ currentUserEmail }) {
    const [filter, setFilter] = useState('all');
    const paged = usePagedQuery(['messages'], (cursor) => firebase.entities.ContactMessage.page({ cursor }));
    const messages = paged.items;
    const [expandedId, setExpandedId] = useState(null);
    const [responseTexts, setResponseTexts] = useState({});

    const closeReply = (messageId) => {
        setResponseTexts((prev) => ({ ...prev, [messageId]: '' }));
        setExpandedId(null);
    };
    const { updateStatus, remove, respond } = useMessageMutations(currentUserEmail, closeReply);
    const visible = filterMessages(messages, filter);

    return (
        <Card>
            <TabHeader icon={Mail} title="Messages">
                <FilterPills label="Filter messages" value={filter} onChange={setFilter} options={FILTER_OPTIONS} />
            </TabHeader>
            <CardContent className="p-3 sm:p-5">
                {paged.isLoading ? (
                    <ListLoading />
                ) : visible.length === 0 ? (
                    <EmptyState icon={Mail}>{EMPTY_TEXT[filter]}</EmptyState>
                ) : (
                    <div className="space-y-3">
                        {visible.map((message) => {
                            const unread = message.status === 'unread';
                            const replying = expandedId === message.id;
                            return (
                                <article
                                    key={message.id}
                                    className={`rounded-xl border bg-white p-3 sm:p-4 space-y-3 ${unread ? 'border-blue-200 border-l-4 border-l-blue-600 bg-blue-50/40' : 'border-slate-200'}`}
                                >
                                    <div className="flex items-start justify-between gap-3">
                                        <div className="min-w-0">
                                            <div className="flex flex-wrap items-center gap-2">
                                                <h3 className="font-semibold text-navy break-words">{message.name}</h3>
                                                {unread && (
                                                    <Badge className="bg-blue-600 hover:bg-blue-600 text-white shadow-none">Unread</Badge>
                                                )}
                                            </div>
                                            <p className="text-sm text-slate-600 break-all">{message.email}</p>
                                        </div>
                                        <p className="text-xs text-slate-600 text-right shrink-0">{formatWhen(message.created_at)}</p>
                                    </div>
                                    <p className="text-slate-800 whitespace-pre-wrap break-words">{message.message}</p>

                                    {message.response && (
                                        <div className="p-3 bg-green-50 rounded-lg border border-green-200">
                                            <p className="text-xs font-semibold text-green-800 mb-1">Response from {message.response_by || 'Admin'}</p>
                                            <p className="text-sm text-green-900 whitespace-pre-wrap break-words">{message.response}</p>
                                            {message.response_at && (
                                                <p className="text-xs text-green-800 mt-2">{formatWhen(message.response_at)}</p>
                                            )}
                                        </div>
                                    )}

                                    {replying && (
                                        <div className="space-y-2 p-3 bg-slate-50 rounded-lg border border-slate-200">
                                            <label htmlFor={`response-${message.id}`} className="text-sm font-medium text-slate-700">Your Response</label>
                                            <Textarea
                                                id={`response-${message.id}`}
                                                value={responseTexts[message.id] || ''}
                                                onChange={(e) => setResponseTexts((prev) => ({ ...prev, [message.id]: e.target.value }))}
                                                placeholder="Type your response here..."
                                                rows={4}
                                                className="resize-none bg-white"
                                                autoFocus
                                            />
                                            <div className="flex gap-2">
                                                <Button
                                                    size="sm"
                                                    onClick={() => respond.mutate({ message, response: responseTexts[message.id] })}
                                                    disabled={respond.isPending || !responseTexts[message.id]?.trim()}
                                                    className="h-11 sm:h-9 bg-green-700 hover:bg-green-800 text-white"
                                                >
                                                    {respond.isPending ? <Loader2 className="w-3 h-3 animate-spin mr-1" /> : null}
                                                    Send Response
                                                </Button>
                                                <Button size="sm" variant="outline" className="h-11 sm:h-9" onClick={() => closeReply(message.id)}>
                                                    Cancel
                                                </Button>
                                            </div>
                                        </div>
                                    )}

                                    <div className="flex flex-wrap gap-2">
                                        {!message.response && !replying && (
                                            <Button
                                                size="sm"
                                                onClick={() => setExpandedId(message.id)}
                                                className="h-11 sm:h-9 bg-navy hover:bg-navy-dark text-white"
                                            >
                                                <Reply className="w-4 h-4" aria-hidden="true" />
                                                Reply
                                            </Button>
                                        )}
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            onClick={() => updateStatus.mutate({
                                                messageId: message.id,
                                                status: unread ? 'read' : 'unread'
                                            })}
                                            disabled={updateStatus.isPending}
                                            className="h-11 sm:h-9"
                                        >
                                            {updateStatus.isPending ? <Loader2 className="w-3 h-3 animate-spin mr-1" /> : null}
                                            {unread ? 'Mark as Read' : 'Mark as Unread'}
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            onClick={() => remove.mutate(message.id)}
                                            disabled={remove.isPending}
                                            className={`${TAP} px-0 ml-auto text-red-700 border-red-200 hover:bg-red-50 hover:text-red-800`}
                                            aria-label="Delete message"
                                            title="Delete message"
                                        >
                                            {remove.isPending ? <Loader2 className="w-3 h-3 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                                        </Button>
                                    </div>
                                </article>
                            );
                        })}
                    </div>
                )}
                {/* "Waiting" and "Closed" filter the messages loaded so far. */}
                <LoadMoreButton paged={paged} />
            </CardContent>
        </Card>
    );
}
