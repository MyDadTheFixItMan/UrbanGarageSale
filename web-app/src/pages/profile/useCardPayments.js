import { useEffect, useState } from 'react';
import { toast } from "sonner";
import { firebase } from '@/api/firebaseClient';
import { API_BASE_URL, apiFetch } from '@/lib/api-base';

const SQUARE_POPUP_NAME = 'squareOAuth';

// POSTs to our API as the signed-in user and returns the JSON body.
// Waits for Firebase to restore the session first: Square's redirect opens a fresh page (in the
// popup) that runs this before sign-in has loaded.
async function postApi(path, body) {
    await firebase.auth.isAuthenticated();
    const currentUser = firebase.currentUser;
    if (!currentUser) throw new Error('Not authenticated');
    const token = await currentUser.getIdToken();
    const response = await apiFetch(`${API_BASE_URL}${path}`, {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json',
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        throw new Error(data.error || data.message || `Request failed (${response.status})`);
    }
    return data;
}

// Asks Square (via our API) whether the seller's connected account can take card payments.
// Returns null if the status could not be checked.
async function verifiedCardPayments() {
    try {
        const data = await postApi('/api/urbanPayment/verifySquareConnectStatus');
        return data.cardPaymentsEnabled === true;
    } catch (error) {
        console.warn('Could not verify Square status:', error.message);
        return null;
    }
}

// Opens an empty centred popup. It must open during the click itself: browsers (Safari above
// all) block popups opened after waiting for the server.
function openBlankPopup(name) {
    const width = 800;
    const height = 700;
    const left = window.screenX + (window.outerWidth - width) / 2;
    const top = window.screenY + (window.outerHeight - height) / 2;
    const popup = window.open('about:blank', name, `width=${width},height=${height},left=${left},top=${top},popup=true`);
    if (!popup) throw new Error('Popup blocked - please allow popups');
    return popup;
}

// Resolves when the user closes the popup.
function waitForClose(popup) {
    return new Promise((resolve) => {
        const timer = setInterval(() => {
            if (popup.closed) {
                clearInterval(timer);
                resolve();
            }
        }, 500);
    });
}

// Square returns to this page inside the popup. Closing it hands back to waitForClose in the
// main window, which refreshes the status. Does nothing in a normal tab.
function closeIfSquarePopup() {
    if (window.opener || window.name === SQUARE_POPUP_NAME) window.close();
}

function cleanOAuthParams() {
    window.history.replaceState({}, document.title, window.location.pathname + '?tab=payments');
}

// Sellers have a Square connection once the API has saved one (squareMerchantId).
const isConnected = (user) => !!user?.squareMerchantId;

// Card payments (Square) state for the profile page: checks the connection on load, finishes
// the OAuth redirect, and runs the "Connect Square" popup and "Disconnect".
export function useCardPayments(user, setUser) {
    // Starts from the profile's stored flag, so the button doesn't show "Enable Card Payments"
    // while Square is being checked.
    const [enabled, setEnabled] = useState(() => isConnected(user) && user?.cardPaymentsEnabled === true);
    const [linking, setLinking] = useState(false);
    const [disconnecting, setDisconnecting] = useState(false);

    // Re-reads the profile and Square status after the popup closes. Returns true if enabled.
    const refresh = async () => {
        const updated = await firebase.auth.me();
        setUser(updated);
        if (!isConnected(updated)) {
            setEnabled(false);
            return false;
        }
        const verified = await verifiedCardPayments();
        const result = verified ?? (updated.cardPaymentsEnabled === true);
        setEnabled(result);
        return result;
    };

    // Status: show the stored flag straight away, then check with Square in the background and
    // trust Square's answer when it comes. The button only changes if the two disagree.
    const merchantId = user?.squareMerchantId;
    const storedEnabled = user?.cardPaymentsEnabled === true;
    useEffect(() => {
        if (!merchantId) {
            setEnabled(false);
            return;
        }
        setEnabled(storedEnabled);
        let cancelled = false;
        verifiedCardPayments().then((verified) => {
            if (!cancelled) setEnabled(verified ?? storedEnabled);
        });
        return () => { cancelled = true; };
    }, [merchantId, storedEnabled]);

    // Square OAuth redirects back here with ?code=&state= (or ?error=&state=).
    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const error = params.get('error');
        const code = params.get('code');
        const state = params.get('state');
        if (error) {
            // Fixed wording only: the address bar's text could be anything a link put there.
            toast.error(error === 'access_denied'
                ? 'Square was not connected. You can connect it any time from your Profile.'
                : 'Square could not be connected. Please try again.');
            cleanOAuthParams();
            closeIfSquarePopup();
            return;
        }
        if (!code || !state) return;

        const toastId = toast.loading('Connecting your Square account...');
        postApi('/api/urbanPayment/handleSquareOAuthCallback', { code, state })
            .then(async (data) => {
                setUser(await firebase.auth.me());
                setEnabled(data.cardPaymentsEnabled === true);
                toast.success('Square connected. You can take card payments in the Urban Pay app.', { id: toastId });
                closeIfSquarePopup();
            })
            .catch((err) => {
                toast.error('Could not connect Square: ' + err.message, { id: toastId });
            })
            .finally(cleanOAuthParams);
    }, [setUser]);

    // Opens Square's sign-in page, where the seller signs in (or creates a free Square account)
    // and allows Urban Garage Sales to take payments for them.
    const connectSquare = async (onOpened) => {
        setLinking(true);
        const toastId = toast.loading('Connecting to Square...');
        let popup = null;
        try {
            popup = openBlankPopup(SQUARE_POPUP_NAME);
            const data = await postApi('/api/urbanPayment/initiateSquareOAuth');
            if (!data.oauthUrl) throw new Error('No Square link received from server');
            toast.success('Opening Square...', { id: toastId });
            onOpened?.();
            popup.location.href = data.oauthUrl;
            await waitForClose(popup);
            if (await refresh()) toast.success('Card payments are on.');
            else toast.info('Square is not connected yet. Finish connecting in the Square window to take card payments.');
        } catch (error) {
            if (popup && !popup.closed) popup.close();
            toast.error(`Could not connect Square: ${error.message}`, { id: toastId });
        } finally {
            setLinking(false);
        }
    };

    // Ends Urban Garage Sales' access to the seller's Square account.
    const disconnectSquare = async (onDone) => {
        setDisconnecting(true);
        try {
            await postApi('/api/urbanPayment/disconnectSquare');
            setUser(await firebase.auth.me());
            setEnabled(false);
            toast.success('Square disconnected. Card payments are off.');
            onDone?.();
        } catch (error) {
            toast.error(`Could not disconnect Square: ${error.message}`);
        } finally {
            setDisconnecting(false);
        }
    };

    return { enabled, connected: isConnected(user), linking, disconnecting, connectSquare, disconnectSquare };
}
