// The iPhone app (ios-app/ in this repo) is a Capacitor shell that opens this website. Inside it,
// Capacitor adds `window.Capacitor` before the page's own scripts run, and a few things work
// better through the phone's own features: the share sheet, location, and Google / Apple sign-in
// (Google refuses to sign in inside an app's web view). Everything here does nothing in a normal
// browser, so the website behaves exactly as before. Capacitor's code is only downloaded inside
// the app.

// Owner's switches for the iPhone app. Changing one needs a website deploy, not an app update.

// Hides buying a paid listing in the iPhone app (the Publish button for paid listings, "Pay" on
// My Listings, and the Payment page's pay button). Off: the app works like the website.
export const HIDE_PAID_LISTINGS_IN_IOS_APP = false;

// Shows "Continue with Apple" in the iPhone app. Turn on only once Sign in with Apple is set up
// (Apple Developer account, and the Apple provider turned on in Firebase). Never shown on the website.
export const SHOW_APPLE_SIGN_IN_IN_APP = false;

/** @returns {any} */
function capacitor() {
    return typeof window === 'undefined' ? undefined : /** @type {any} */ (window).Capacitor;
}

// True inside the iPhone (or a future Android Capacitor) app, false in every browser.
export function isNativeApp() {
    try {
        return capacitor()?.isNativePlatform?.() === true;
    } catch {
        return false;
    }
}

export function isIosApp() {
    return isNativeApp() && capacitor()?.getPlatform?.() === 'ios';
}

// True when paid listings can't be bought here (only in the iPhone app, and only with the switch on).
export function paidListingsHidden() {
    return HIDE_PAID_LISTINGS_IN_IOS_APP && isIosApp();
}

/** @type {Map<string, Promise<any>>} */
const plugins = new Map();

// The app's native code for a Capacitor plugin. Loads @capacitor/core the first time.
/** @param {string} name */
function nativePlugin(name) {
    if (!plugins.has(name)) {
        plugins.set(name, import('@capacitor/core').then(({ registerPlugin }) => registerPlugin(name)));
    }
    return plugins.get(name);
}

const isCancel = (error) => /cancel|error 1001\b/i.test(String(error?.message || error || ''));

/**
 * Opens the phone's share sheet. Same answers as openShareSheet in lib/share.js.
 * @param {{ title?: string, text?: string, url?: string }} data
 * @returns {Promise<'shared' | 'cancelled' | 'unavailable'>}
 */
export async function nativeShare({ title, text, url }) {
    try {
        const Share = await nativePlugin('Share');
        await Share.share({ title, text, url, dialogTitle: title });
        return 'shared';
    } catch (error) {
        return isCancel(error) ? 'cancelled' : 'unavailable';
    }
}

/** @param {Blob} file */
async function base64Of(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
}

/**
 * Shares an image (the seller's flyer). The share sheet takes files from the phone's storage, so
 * it's saved to the app's cache first.
 * @param {File} file
 * @returns {Promise<'shared' | 'cancelled' | 'unavailable'>}
 */
export async function nativeShareFile(file) {
    try {
        const [Filesystem, Share] = await Promise.all([nativePlugin('Filesystem'), nativePlugin('Share')]);
        const { uri } = await Filesystem.writeFile({ path: file.name || 'flyer.jpg', data: await base64Of(file), directory: 'CACHE' });
        await Share.share({ files: [uri] });
        return 'shared';
    } catch (error) {
        return isCancel(error) ? 'cancelled' : 'unavailable';
    }
}

/**
 * Where the phone is, through the app's own location permission (in the web view, iPhones would
 * ask a second time for the website). Null if the person says no or it can't be found.
 * @param {{ maximumAge?: number, timeout?: number }} [options]
 * @returns {Promise<{ latitude: number, longitude: number } | null>}
 */
export async function nativeCurrentPosition(options = {}) {
    try {
        const Geolocation = await nativePlugin('Geolocation');
        const { coords } = await Geolocation.getCurrentPosition({ enableHighAccuracy: false, ...options });
        return { latitude: coords.latitude, longitude: coords.longitude };
    } catch {
        return null;
    }
}

/**
 * Signs in with Google or Apple on the phone itself and hands back what the website's Firebase
 * needs to finish signing in (signInWithCredential). The app is set up with skipNativeAuth, so
 * the phone never keeps its own Firebase session. A cancelled sign-in throws with the same code
 * as a closed popup on the website.
 * @param {'google' | 'apple'} provider
 * @returns {Promise<{ idToken: string, accessToken?: string, nonce?: string, displayName?: string }>}
 */
export async function nativeOAuthSignIn(provider) {
    const FirebaseAuthentication = await nativePlugin('FirebaseAuthentication');
    let result;
    try {
        result = provider === 'apple'
            ? await FirebaseAuthentication.signInWithApple({ skipNativeAuth: true })
            : await FirebaseAuthentication.signInWithGoogle({ skipNativeAuth: true });
    } catch (error) {
        throw Object.assign(new Error(error?.message || 'Sign in failed'), {
            code: isCancel(error) ? 'auth/popup-closed-by-user' : 'auth/native-sign-in-failed',
        });
    }
    const credential = result?.credential;
    if (!credential?.idToken) {
        throw Object.assign(new Error('No sign-in token came back'), { code: 'auth/native-sign-in-failed' });
    }
    return {
        idToken: credential.idToken,
        accessToken: credential.accessToken || undefined,
        nonce: credential.nonce || undefined,
        displayName: result?.user?.displayName || undefined,
    };
}

/**
 * Not used yet: notifications need a server that sends them (see ios-app/README.md). Asks the
 * person for permission and returns the phone's notification token, or null if they said no.
 * Call it only after the person has chosen to turn notifications on.
 * @returns {Promise<string | null>}
 */
export async function enablePushNotifications() {
    if (!isNativeApp()) return null;
    const PushNotifications = await nativePlugin('PushNotifications');
    const { receive } = await PushNotifications.requestPermissions();
    if (receive !== 'granted') return null;
    /** @type {(token: string | null) => void} */
    let finish;
    const token = new Promise((resolve) => { finish = resolve; });
    const handles = await Promise.all([
        PushNotifications.addListener('registration', ({ value }) => finish(value)),
        PushNotifications.addListener('registrationError', () => finish(null)),
    ]);
    await PushNotifications.register();
    const value = await token;
    handles.forEach((handle) => handle.remove());
    return value;
}
