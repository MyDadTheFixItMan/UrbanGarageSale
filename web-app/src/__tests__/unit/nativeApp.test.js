// The iPhone app check and the native features behind it (lib/nativeApp.js). Capacitor's plugins
// are faked: registerPlugin hands back a stand-in that calls whatever the test put in
// `nativePlugins`. Like Capacitor's own, it has no `then`, so it isn't mistaken for a promise.

const nativePlugins = {};
jest.mock('@capacitor/core', () => ({
  registerPlugin: jest.fn((name) => new Proxy({}, {
    get: (_t, method) => (method === 'then' ? undefined : (...args) => nativePlugins[name][method](...args)),
  })),
}));

import {
  HIDE_PAID_LISTINGS_IN_IOS_APP,
  SHOW_APPLE_SIGN_IN_IN_APP,
  enablePushNotifications,
  isIosApp,
  isNativeApp,
  nativeCurrentPosition,
  nativeOAuthSignIn,
  nativeShare,
  openCheckout,
  paidListingsHidden,
} from '@/lib/nativeApp';

// What Capacitor puts on the page inside the app.
function inApp(platform = 'ios') {
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => platform };
}

afterEach(() => {
  delete window.Capacitor;
  Object.keys(nativePlugins).forEach((name) => delete nativePlugins[name]);
});

describe('isNativeApp / isIosApp', () => {
  it('is false in a browser', () => {
    expect(isNativeApp()).toBe(false);
    expect(isIosApp()).toBe(false);
  });

  it('is false when the page has a Capacitor object that is not the app', () => {
    window.Capacitor = { isNativePlatform: () => false, getPlatform: () => 'web' };
    expect(isNativeApp()).toBe(false);
    expect(isIosApp()).toBe(false);
  });

  it('is true inside the iPhone app', () => {
    inApp('ios');
    expect(isNativeApp()).toBe(true);
    expect(isIosApp()).toBe(true);
  });

  it('knows an Android app is not the iPhone app', () => {
    inApp('android');
    expect(isNativeApp()).toBe(true);
    expect(isIosApp()).toBe(false);
  });

  it('copes with a Capacitor object that throws', () => {
    window.Capacitor = { isNativePlatform: () => { throw new Error('broken'); } };
    expect(isNativeApp()).toBe(false);
  });
});

describe("the owner's switches", () => {
  it('start off, so the app works like the website', () => {
    expect(HIDE_PAID_LISTINGS_IN_IOS_APP).toBe(false);
    expect(SHOW_APPLE_SIGN_IN_IN_APP).toBe(false);
  });

  it('never hide paid listings on the website', () => {
    expect(paidListingsHidden()).toBe(false);
  });

  it('leave paid listings in the iPhone app while the switch is off', () => {
    inApp('ios');
    expect(paidListingsHidden()).toBe(false);
  });
});

describe('nativeShare', () => {
  it("opens the phone's share sheet", async () => {
    nativePlugins.Share = { share: jest.fn().mockResolvedValue({}) };
    await expect(nativeShare({ title: 'Sale', text: 'Sat', url: 'https://x.test' })).resolves.toBe('shared');
    expect(nativePlugins.Share.share).toHaveBeenCalledWith({ title: 'Sale', text: 'Sat', url: 'https://x.test', dialogTitle: 'Sale' });
  });

  it('tells a cancelled share from a failed one', async () => {
    nativePlugins.Share = { share: jest.fn().mockRejectedValue(new Error('Share canceled')) };
    await expect(nativeShare({ url: 'https://x.test' })).resolves.toBe('cancelled');

    nativePlugins.Share = { share: jest.fn().mockRejectedValue(new Error('Something else')) };
    await expect(nativeShare({ url: 'https://x.test' })).resolves.toBe('unavailable');
  });
});

describe('openCheckout', () => {
  it('goes to Checkout as before on the website', async () => {
    await expect(openCheckout('http://localhost/#checkout')).resolves.toBe('redirected');
    expect(window.location.hash).toBe('#checkout');
  });

  it('opens Checkout in a Safari sheet in the app and resolves once it is closed', async () => {
    inApp('ios');
    let closeSheet;
    const remove = jest.fn();
    nativePlugins.Browser = {
      addListener: jest.fn(async (event, callback) => {
        if (event === 'browserFinished') closeSheet = callback;
        return { remove };
      }),
      open: jest.fn(async () => {}),
    };

    let outcome;
    const opening = openCheckout('https://checkout.stripe.com/c/pay/cs_test').then((result) => { outcome = result; });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(nativePlugins.Browser.open).toHaveBeenCalledWith({ url: 'https://checkout.stripe.com/c/pay/cs_test', presentationStyle: 'fullscreen' });
    expect(outcome).toBeUndefined();

    closeSheet();
    await opening;
    expect(outcome).toBe('closed');
    expect(remove).toHaveBeenCalled();
  });

  it('stops listening if the sheet fails to open', async () => {
    inApp('ios');
    const remove = jest.fn();
    nativePlugins.Browser = {
      addListener: jest.fn(async () => ({ remove })),
      open: jest.fn().mockRejectedValue(new Error('No sheet')),
    };
    await expect(openCheckout('https://checkout.stripe.com/x')).rejects.toThrow('No sheet');
    expect(remove).toHaveBeenCalled();
  });
});

describe('nativeCurrentPosition', () => {
  it("returns the phone's position", async () => {
    nativePlugins.Geolocation = { getCurrentPosition: jest.fn().mockResolvedValue({ coords: { latitude: -37.8, longitude: 144.9, accuracy: 20 } }) };
    await expect(nativeCurrentPosition({ timeout: 15000 })).resolves.toEqual({ latitude: -37.8, longitude: 144.9 });
    expect(nativePlugins.Geolocation.getCurrentPosition).toHaveBeenCalledWith({ enableHighAccuracy: false, timeout: 15000 });
  });

  it('is null when the person says no', async () => {
    nativePlugins.Geolocation = { getCurrentPosition: jest.fn().mockRejectedValue(new Error('Location permission was denied')) };
    await expect(nativeCurrentPosition()).resolves.toBeNull();
  });
});

describe('nativeOAuthSignIn', () => {
  it('signs in with Google on the phone without a native Firebase session', async () => {
    nativePlugins.FirebaseAuthentication = {
      signInWithGoogle: jest.fn().mockResolvedValue({ user: null, credential: { providerId: 'google.com', idToken: 'g-id', accessToken: 'g-access' } }),
    };
    await expect(nativeOAuthSignIn('google')).resolves.toEqual({ idToken: 'g-id', accessToken: 'g-access', nonce: undefined, displayName: undefined });
    expect(nativePlugins.FirebaseAuthentication.signInWithGoogle).toHaveBeenCalledWith({ skipNativeAuth: true });
  });

  it("returns Apple's token, nonce and the name Apple gives on first sign-in", async () => {
    nativePlugins.FirebaseAuthentication = {
      signInWithApple: jest.fn().mockResolvedValue({ user: { displayName: 'Sam Lee' }, credential: { providerId: 'apple.com', idToken: 'a-id', nonce: 'raw-nonce' } }),
    };
    await expect(nativeOAuthSignIn('apple')).resolves.toEqual({ idToken: 'a-id', accessToken: undefined, nonce: 'raw-nonce', displayName: 'Sam Lee' });
    expect(nativePlugins.FirebaseAuthentication.signInWithApple).toHaveBeenCalledWith({ skipNativeAuth: true });
  });

  it('reports a cancelled sign-in like a closed popup', async () => {
    nativePlugins.FirebaseAuthentication = { signInWithGoogle: jest.fn().mockRejectedValue(new Error('The user canceled the sign-in flow.')) };
    await expect(nativeOAuthSignIn('google')).rejects.toMatchObject({ code: 'auth/popup-closed-by-user' });

    nativePlugins.FirebaseAuthentication = {
      signInWithApple: jest.fn().mockRejectedValue(new Error('The operation couldn’t be completed. (com.apple.AuthenticationServices.AuthorizationError error 1001.)')),
    };
    await expect(nativeOAuthSignIn('apple')).rejects.toMatchObject({ code: 'auth/popup-closed-by-user' });
  });

  it('fails plainly on other errors or without a token', async () => {
    nativePlugins.FirebaseAuthentication = { signInWithGoogle: jest.fn().mockRejectedValue(new Error('Network error')) };
    await expect(nativeOAuthSignIn('google')).rejects.toMatchObject({ code: 'auth/native-sign-in-failed' });

    nativePlugins.FirebaseAuthentication = { signInWithGoogle: jest.fn().mockResolvedValue({ user: null, credential: null }) };
    await expect(nativeOAuthSignIn('google')).rejects.toMatchObject({ code: 'auth/native-sign-in-failed' });
  });
});

describe('enablePushNotifications', () => {
  it('does nothing on the website', async () => {
    await expect(enablePushNotifications()).resolves.toBeNull();
  });

  it("returns null when the person doesn't allow notifications, without registering", async () => {
    inApp('ios');
    nativePlugins.PushNotifications = { requestPermissions: jest.fn().mockResolvedValue({ receive: 'denied' }), register: jest.fn() };
    await expect(enablePushNotifications()).resolves.toBeNull();
    expect(nativePlugins.PushNotifications.register).not.toHaveBeenCalled();
  });

  it("returns the phone's token once allowed", async () => {
    inApp('ios');
    const listeners = {};
    const remove = jest.fn();
    nativePlugins.PushNotifications = {
      requestPermissions: jest.fn().mockResolvedValue({ receive: 'granted' }),
      addListener: jest.fn(async (event, callback) => {
        listeners[event] = callback;
        return { remove };
      }),
      register: jest.fn(async () => listeners.registration({ value: 'apns-token' })),
    };
    await expect(enablePushNotifications()).resolves.toBe('apns-token');
    expect(remove).toHaveBeenCalledTimes(2);
  });
});
