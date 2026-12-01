import React, { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2, X, Eye, Trash2, ShieldCheck, Search, Users } from 'lucide-react';
import { toast } from "sonner";
import { format, parseISO } from 'date-fns';
import { firebase } from '@/api/firebaseClient';
import { AU_STATES } from '@/api/firebase/entities';
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AU_DATE, AU_DATE_TIME } from '@/lib/format';
import { splitUsersByProfile, isFullPostcode } from './adminStats';
import ConfirmDeleteDialog from './ConfirmDialog';
import { UserDetailsDialog, ChangeRoleDialog } from './UserDialogs';
import { ADMIN_KEY, usePagedQuery, LoadMoreButton, ListLoading } from './usePagedQuery';
import { TabHeader, EmptyState, TAP } from './adminUi';

export default function UsersTab({ currentUserEmail }) {
    const queryClient = useQueryClient();
    const [stateFilter, setStateFilter] = useState('all');
    const [postcodeFilter, setPostcodeFilter] = useState('');
    const [userToDelete, setUserToDelete] = useState(null);
    const [userToPromote, setUserToPromote] = useState(null);
    const [selectedUser, setSelectedUser] = useState(null);

    // Filters run in the query; the postcode only once all four digits are typed.
    const state = stateFilter === 'all' ? undefined : stateFilter;
    const postcode = isFullPostcode(postcodeFilter) ? postcodeFilter : undefined;
    const paged = usePagedQuery(['users', state, postcode], (cursor) =>
        firebase.entities.User.page({ state, postcode, cursor }));
    // Incomplete sign-ups are only found among the users loaded so far.
    const { complete: filteredUsers, incomplete: incompleteUsers } = useMemo(
        () => splitUsersByProfile(paged.items), [paged.items]);

    const refreshUsers = () => queryClient.invalidateQueries({ queryKey: [ADMIN_KEY] });

    const deleteUserMutation = useMutation({
        mutationFn: (userId) => firebase.entities.User.delete(userId),
        onSuccess: async () => {
            await refreshUsers();
            setUserToDelete(null);
            toast.success('User deleted successfully');
        },
        onError: (error) => {
            toast.error('Failed to delete user: ' + error.message);
        },
    });

    const cleanupMutation = useMutation({
        mutationFn: async () => {
            if (incompleteUsers.length === 0) {
                throw new Error('No incomplete users to clean up');
            }
            await Promise.all(incompleteUsers.map((u) => firebase.entities.User.delete(u.id)));
            return incompleteUsers.length;
        },
        onSuccess: async (count) => {
            await refreshUsers();
            toast.success(`Successfully deleted ${count} incomplete user(s)`);
        },
        onError: (error) => {
            toast.error('Failed to clean up incomplete users: ' + error.message);
        },
    });

    const changeRoleMutation = useMutation({
        mutationFn: ({ userId, newRole }) => firebase.entities.User.setRole(userId, newRole),
        onSuccess: () => {
            refreshUsers();
            setUserToPromote(null);
            toast.success('User role updated successfully');
        },
        onError: (error) => {
            toast.error('Failed to update user role: ' + error.message);
        },
    });

    return (
        <Card>
            <TabHeader icon={Users} title="Registered Users" count={`${filteredUsers.length}${paged.hasMore ? '+' : ''}`}>
                <Select value={stateFilter} onValueChange={setStateFilter}>
                    <SelectTrigger className="h-11 sm:h-9 w-32 bg-white" aria-label="Filter users by state">
                        <SelectValue placeholder="All States" />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value="all">All States</SelectItem>
                        {AU_STATES.map((s) => (
                            <SelectItem key={s} value={s}>{s}</SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                <div className="relative">
                    <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" aria-hidden="true" />
                    <Input
                        placeholder="Postcode..."
                        aria-label="Filter users by postcode"
                        inputMode="numeric"
                        maxLength={4}
                        value={postcodeFilter}
                        onChange={(e) => setPostcodeFilter(e.target.value.trim())}
                        className="h-11 sm:h-9 pl-9 w-32 bg-white"
                    />
                </div>
                {incompleteUsers.length > 0 && (
                    <Button
                        onClick={() => cleanupMutation.mutate()}
                        disabled={cleanupMutation.isPending}
                        variant="outline"
                        size="sm"
                        className="h-11 sm:h-9 gap-2 text-red-700 border-red-200 hover:bg-red-50 hover:text-red-800"
                    >
                        {cleanupMutation.isPending ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                            <>
                                <X className="w-4 h-4" />
                                Cleanup {incompleteUsers.length} Incomplete User(s)
                            </>
                        )}
                    </Button>
                )}
            </TabHeader>
            <CardContent className="p-3 sm:p-5">
                {paged.isLoading ? (
                    <ListLoading />
                ) : filteredUsers.length === 0 ? (
                    <EmptyState icon={Users}>No users found</EmptyState>
                ) : (
                    <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
                        {filteredUsers.map((u) => (
                            <li key={u.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 p-3 sm:grid-cols-[minmax(0,1fr)_14rem_auto] sm:gap-x-4 hover:bg-slate-50">
                                <div className="min-w-0 col-start-1 row-start-1">
                                    <div className="flex items-center gap-2 min-w-0">
                                        <p className="font-semibold text-navy truncate">
                                            {u.full_name || 'No name'}
                                        </p>
                                        {u.role === 'admin' && (
                                            <Badge variant="outline" className="border-transparent bg-purple-100 text-purple-800">Admin</Badge>
                                        )}
                                    </div>
                                    <p className="text-sm text-slate-600 truncate">{u.email}</p>
                                </div>
                                <div className="col-start-1 row-start-2 flex flex-wrap gap-x-2 text-xs text-slate-600 sm:col-start-2 sm:row-start-1 sm:flex-col sm:gap-0">
                                    {(u.state || u.postcode) && <span>{[u.state, u.postcode].filter(Boolean).join(' • ')}</span>}
                                    {u.last_login && (
                                        <span>Last login: {format(parseISO(u.last_login), AU_DATE_TIME)}</span>
                                    )}
                                    {!u.last_login && u.created_date && (
                                        <span>Joined: {format(parseISO(u.created_date), AU_DATE)}</span>
                                    )}
                                </div>
                                <div className="col-start-2 row-start-1 row-span-2 flex items-center gap-1.5 sm:gap-2 sm:col-start-3 sm:row-span-1">
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={() => setSelectedUser(u)}
                                        className={`${TAP} px-0 text-blue-700 border-blue-200 hover:bg-blue-50 hover:text-blue-800`}
                                        title="View user details"
                                        aria-label="View user details"
                                    >
                                        <Eye className="w-4 h-4" aria-hidden="true" />
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={() => setUserToPromote(u)}
                                        className={`${TAP} px-0 text-purple-700 border-purple-200 hover:bg-purple-50 hover:text-purple-800`}
                                        title="Change user role"
                                        aria-label="Change user role"
                                    >
                                        <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                                    </Button>
                                    {u.email !== currentUserEmail && (
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            onClick={() => setUserToDelete(u)}
                                            className={`${TAP} px-0 text-red-700 border-red-200 hover:bg-red-50 hover:text-red-800`}
                                            title="Delete user"
                                            aria-label="Delete user"
                                        >
                                            <Trash2 className="w-4 h-4" aria-hidden="true" />
                                        </Button>
                                    )}
                                </div>
                            </li>
                        ))}
                    </ul>
                )}
                <LoadMoreButton paged={paged} />
            </CardContent>

            <UserDetailsDialog user={selectedUser} onClose={() => setSelectedUser(null)} />

            <ConfirmDeleteDialog
                open={!!userToDelete}
                onClose={() => setUserToDelete(null)}
                title="Delete User"
                description="Permanently remove this user from the system"
                itemName={userToDelete?.full_name || userToDelete?.email}
                onConfirm={() => deleteUserMutation.mutate(userToDelete.id)}
                pending={deleteUserMutation.isPending}
            />

            <ChangeRoleDialog
                user={userToPromote}
                isSelf={userToPromote?.email === currentUserEmail}
                onClose={() => setUserToPromote(null)}
                onChangeRole={(newRole) => changeRoleMutation.mutate({ userId: userToPromote.id, newRole })}
                pending={changeRoleMutation.isPending}
            />
        </Card>
    );
}
