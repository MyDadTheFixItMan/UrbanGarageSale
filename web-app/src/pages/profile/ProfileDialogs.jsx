import React, { useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Loader2, Pencil, Printer } from 'lucide-react';
import { toast } from "sonner";
import { firebase } from '@/api/firebaseClient';
import GooglePlacesAutocomplete from '@/components/GooglePlacesAutocomplete';
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from "@/components/ui/dialog";
import AddressParts from '@/components/AddressParts';
import { addressDetails, areaPoint, displayAddress, needsAreaPoint } from '@/lib/addressDetails';
import { MIN_PASSWORD_LENGTH } from '@/lib/password';
import { paperSizes } from '../../utils/printGarageSaleSign';
import { changePasswordProblem } from './profileListings';
import { PHONE_PLACEHOLDER, normalizePhone, profileProblem } from '../login/loginForms';

const profileForm = (user) => ({
    email: user?.email || '',
    full_name: user?.full_name || '',
    address: user?.address || '',
    suburb: user?.suburb || '',
    postcode: user?.postcode || '',
    state: user?.state || '',
    phone: user?.phone || '',
});

// The form behind Edit Profile and Complete Profile. Every field is needed, including for
// accounts made with Google, Facebook or Apple, which start without an address or phone number.
// The address's suburb, postcode and state are checked once it's been looked up.
function useProfileForm(user, onSaved, successMessage) {
    const [form, setForm] = useState(() => profileForm(user));
    // Set while saving, so a double click saves once (isPending only changes on the next render).
    const saving = useRef(false);

    const saveMutation = useMutation({
        mutationFn: async (data) => {
            const saved = {
                ...data,
                ...await addressDetails(data.address, data),
                // The weekly sales email's area follows the address.
                ...(needsAreaPoint(user, data.address) ? await areaPoint(data.address) : {}),
                full_name: data.full_name.trim(),
            };
            const missing = profileProblem(saved);
            if (missing) throw new Error(missing);
            await firebase.auth.updateProfile(saved);
            return saved;
        },
        onSuccess: (saved) => {
            onSaved(saved);
            toast.success(successMessage);
        },
        onError: (error) => toast.error('Failed to update profile: ' + error.message),
        onSettled: () => { saving.current = false; },
    });

    const save = () => {
        if (saving.current) return;
        const missing = profileProblem(form, { addressLookedUp: false });
        if (missing) {
            toast.error(missing);
            return;
        }
        const result = normalizePhone(form.phone);
        if (result.problem) {
            toast.error(result.problem);
            return;
        }
        saving.current = true;
        saveMutation.mutate({ ...form, phone: result.phone });
    };

    return { form, setForm, save, isSaving: saveMutation.isPending, reset: () => setForm(profileForm(user)) };
}

function ProfileFields({ form, setForm, savedAddress = undefined }) {
    const set = (field) => (e) => setForm((prev) => ({ ...prev, [field]: e.target.value }));
    return (
        <>
            <div>
                <Label htmlFor="profile-name">Name</Label>
                <Input id="profile-name" value={form.full_name} onChange={set('full_name')} className="mt-1.5" />
            </div>
            <div>
                <Label htmlFor="profile-address">Address</Label>
                {savedAddress !== undefined && (
                    <div className="text-sm text-slate-600 mb-2 p-2 bg-slate-50 rounded border border-slate-200">
                        Saved: {savedAddress || 'Not set'}
                    </div>
                )}
                <GooglePlacesAutocomplete
                    id="profile-address"
                    value={form.address}
                    onChange={(address) => setForm((prev) => ({ ...prev, address, suburb: '', postcode: '', state: '' }))}
                    onSelect={(place) => {
                        if (place.address) {
                            setForm((prev) => ({ ...prev, address: place.address, suburb: place.suburb || '', postcode: place.postcode || '', state: place.state || '' }));
                        }
                    }}
                    placeholder="Start typing, then pick your address"
                    className="mt-1.5"
                />
                <AddressParts suburb={form.suburb} state={form.state} postcode={form.postcode} />
            </div>
            <div>
                <Label htmlFor="profile-phone">Phone Number</Label>
                <Input id="profile-phone" type="tel" value={form.phone} onChange={set('phone')}
                    placeholder={PHONE_PLACEHOLDER} className="mt-1.5" />
            </div>
        </>
    );
}

export function EditProfileDialog({ user, onSaved }) {
    const [open, setOpen] = useState(false);
    const profile = useProfileForm(user, (saved) => {
        onSaved(saved);
        setOpen(false);
    }, 'Profile updated successfully');

    const handleOpenChange = (next) => {
        if (next) profile.reset();
        setOpen(next);
    };

    return (
        <Dialog open={open} onOpenChange={handleOpenChange}>
            <DialogTrigger asChild>
                <Button variant="outline" size="sm" className="gap-2 flex-1 h-auto min-h-8 py-1.5 whitespace-normal leading-tight md:whitespace-nowrap">
                    <Pencil className="w-4 h-4" />
                    Edit Profile
                </Button>
            </DialogTrigger>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>Edit Profile</DialogTitle>
                    <DialogDescription>Update your profile information below</DialogDescription>
                </DialogHeader>
                <div className="space-y-4 pt-4">
                    <ProfileFields form={profile.form} setForm={profile.setForm} savedAddress={displayAddress(user)} />
                    <div>
                        <Label htmlFor="profile-email">Email Address</Label>
                        <Input id="profile-email" type="email" value={profile.form.email}
                            onChange={(e) => profile.setForm((prev) => ({ ...prev, email: e.target.value }))} className="mt-1.5" />
                    </div>
                    <Button
                        onClick={profile.save}
                        disabled={profile.isSaving}
                        className="w-full bg-navy hover:bg-navy-dark"
                    >
                        {profile.isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Save Changes'}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}

// Shown over every page (see Layout.jsx) to someone signed in whose profile is missing details,
// such as a new Google, Facebook or Apple account. It can't be closed, only completed or left by
// signing out.
export function CompleteProfileDialog({ user, onSaved, onSignOut }) {
    const profile = useProfileForm(user, onSaved, 'Thanks, your profile is complete');
    const keepOpen = (e) => e.preventDefault();

    return (
        <Dialog open>
            <DialogContent hideClose onEscapeKeyDown={keepOpen} onInteractOutside={keepOpen}>
                <DialogHeader>
                    <DialogTitle>Complete your profile</DialogTitle>
                    <DialogDescription>
                        Before you continue, please add your name, phone number and address.
                    </DialogDescription>
                </DialogHeader>
                <div className="space-y-4 pt-2">
                    <ProfileFields form={profile.form} setForm={profile.setForm} />
                    <Button
                        onClick={profile.save}
                        disabled={profile.isSaving}
                        className="w-full bg-navy hover:bg-navy-dark"
                    >
                        {profile.isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Save and Continue'}
                    </Button>
                    <Button variant="ghost" onClick={onSignOut} className="w-full">
                        Sign out
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}

const EMPTY_PASSWORDS = { currentPassword: '', newPassword: '', confirmPassword: '' };

export function ChangePasswordDialog({ email }) {
    const [open, setOpen] = useState(false);
    const [form, setForm] = useState(EMPTY_PASSWORDS);
    const [error, setError] = useState('');
    const [sendingReset, setSendingReset] = useState(false);
    const set = (field) => (e) => setForm((prev) => ({ ...prev, [field]: e.target.value }));

    const changeMutation = useMutation({
        mutationFn: ({ currentPassword, newPassword }) => firebase.auth.changePassword(currentPassword, newPassword),
        onSuccess: () => {
            setForm(EMPTY_PASSWORDS);
            setError('');
            setOpen(false);
            toast.success('Password changed successfully');
        },
        onError: (err) => setError(err.message || 'Failed to change password'),
    });

    const handleSubmit = (e) => {
        e.preventDefault();
        const problem = changePasswordProblem(form);
        setError(problem || '');
        if (!problem) changeMutation.mutate(form);
    };

    const handleResetPassword = async () => {
        setSendingReset(true);
        try {
            await firebase.auth.resetPassword(email);
            toast.success('Password reset email sent to your inbox');
            setOpen(false);
        } catch (err) {
            toast.error(err.message || 'Failed to send reset email');
        } finally {
            setSendingReset(false);
        }
    };

    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
                <Button variant="outline" size="sm" className="gap-2 flex-1 h-auto min-h-8 py-1.5 whitespace-normal leading-tight md:whitespace-nowrap">
                    <Pencil className="w-4 h-4" />
                    Change Password
                </Button>
            </DialogTrigger>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>Change Password</DialogTitle>
                    <DialogDescription>Enter your current password and a new password</DialogDescription>
                </DialogHeader>
                <form onSubmit={handleSubmit} className="space-y-4 pt-4">
                    <div>
                        <Label htmlFor="current-password">Current Password</Label>
                        <Input id="current-password" type="password" value={form.currentPassword} onChange={set('currentPassword')} className="mt-1.5" placeholder="Enter current password" />
                    </div>
                    <div>
                        <Label htmlFor="new-password">New Password</Label>
                        <Input
                            id="new-password"
                            type="password"
                            value={form.newPassword}
                            onChange={set('newPassword')}
                            className="mt-1.5"
                            placeholder={`New password (min ${MIN_PASSWORD_LENGTH} characters, letters and numbers)`}
                        />
                    </div>
                    <div>
                        <Label htmlFor="confirm-password">Confirm New Password</Label>
                        <Input id="confirm-password" type="password" value={form.confirmPassword} onChange={set('confirmPassword')} className="mt-1.5" placeholder="Confirm new password" />
                    </div>
                    {error && (
                        <div role="alert" className="text-sm text-red-600 bg-red-50 p-3 rounded">
                            {error}
                        </div>
                    )}
                    <Button type="submit" disabled={changeMutation.isPending} className="w-full bg-navy hover:bg-navy-dark">
                        {changeMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Update Password'}
                    </Button>
                    <div className="pt-2 border-t">
                        <p className="text-sm text-slate-500 mb-3">Or send password reset email:</p>
                        <Button type="button" variant="outline" className="w-full" onClick={handleResetPassword} disabled={sendingReset}>
                            {sendingReset ? (
                                <>
                                    <Loader2 className="w-4 h-4 animate-spin mr-2" />
                                    Sending...
                                </>
                            ) : (
                                'Send Reset Email'
                            )}
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}

export function PrintSignDialog({ listing, onClose, onPrint }) {
    const [size, setSize] = useState('A4');
    // Printing clears `listing`, but the dialog stays up while it animates closed, and the print
    // window can pause that. Keep the listing so the button still works if it's clicked again.
    const lastListing = useRef(listing);
    if (listing) lastListing.current = listing;
    return (
        <Dialog open={!!listing} onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="sm:max-w-[400px]">
                <DialogHeader>
                    <DialogTitle>Print Garage Sale Sign</DialogTitle>
                    <DialogDescription>Select the paper size for your garage sale sign</DialogDescription>
                </DialogHeader>
                <div className="grid gap-4 py-4">
                    <div className="space-y-3">
                        {Object.entries(paperSizes).map(([key, paper]) => (
                            <label key={key} className="flex items-center p-3 border border-slate-200 rounded-lg cursor-pointer hover:bg-slate-50 transition-colors">
                                <input
                                    type="radio"
                                    name="paper-size"
                                    value={key}
                                    checked={size === key}
                                    onChange={(e) => setSize(e.target.value)}
                                    className="w-4 h-4"
                                />
                                <span className="ml-3 font-medium text-slate-700">{paper.name}</span>
                            </label>
                        ))}
                    </div>
                    {paperSizes[size].note && <p className="text-sm text-slate-600">{paperSizes[size].note}</p>}
                </div>
                <div className="flex gap-3 justify-end">
                    <Button variant="outline" onClick={onClose}>
                        Cancel
                    </Button>
                    <Button className="bg-navy hover:bg-navy-dark" onClick={() => onPrint(lastListing.current, size)}>
                        <Printer className="w-4 h-4 mr-2" />
                        Print Sign
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}

// Card payments go to the seller's own Square account. Square's sign-in page also lets sellers
// create a free Square account, so there is one button for both.
export function SquareSetupDialog({ open, onOpenChange, connected, enabled, businessName, linking, disconnecting, onConnect, onDisconnect }) {
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>{connected ? 'Card Payments' : 'Set Up Card Payments'}</DialogTitle>
                    <DialogDescription>
                        Card payments are taken with Tap to Pay in the Urban Pay app and paid into your own Square account.
                    </DialogDescription>
                </DialogHeader>

                <div className="bg-blue-50 border border-blue-200 rounded-md p-3 mb-2">
                    <p className="text-sm text-blue-900">
                        <span className="font-semibold">✓ Note:</span> Card payments can only be accepted when you have at least one live listing active.
                    </p>
                </div>

                {connected ? (
                    <div className="border rounded-lg p-4">
                        <h3 className="font-semibold text-sm mb-2">
                            {enabled ? 'Square connected' : 'Square needs attention'}
                        </h3>
                        <p className="text-xs text-slate-600 mb-4">
                            {enabled
                                ? `Card payments go to ${businessName || 'your Square account'}. Square takes its card fee from each payment.`
                                : 'Square isn\'t accepting card payments for this account right now. Check your Square Dashboard, or connect Square again.'}
                        </p>
                        <div className="flex flex-col gap-2">
                            {!enabled && (
                                <Button onClick={onConnect} disabled={linking} className="w-full bg-blue-600 hover:bg-blue-700 text-white">
                                    {linking ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Opening Square...</> : 'Connect Square again'}
                                </Button>
                            )}
                            <Button variant="outline" onClick={onDisconnect} disabled={disconnecting} className="w-full">
                                {disconnecting ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Disconnecting...</> : 'Disconnect Square'}
                            </Button>
                        </div>
                    </div>
                ) : (
                    <div className="border rounded-lg p-4 hover:bg-slate-50 transition">
                        <h3 className="font-semibold text-sm mb-2">Connect your Square account</h3>
                        <p className="text-xs text-slate-600 mb-4">
                            Sign in to Square, or create a free Square account, and allow Urban Garage Sales to take payments for you. Square charges its card fee (from 1.6% per tap) from each payment.
                        </p>
                        <Button onClick={onConnect} disabled={linking} className="w-full bg-blue-600 hover:bg-blue-700 text-white">
                            {linking ? (
                                <>
                                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                                    Opening Square...
                                </>
                            ) : (
                                'Connect Square'
                            )}
                        </Button>
                    </div>
                )}
            </DialogContent>
        </Dialog>
    );
}
