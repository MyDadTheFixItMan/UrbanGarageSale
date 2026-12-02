import { act, renderHook, waitFor } from '@testing-library/react';

jest.mock('@/api/firebaseClient', () => ({
  firebase: { auth: { me: jest.fn(), isAuthenticated: jest.fn(() => Promise.resolve(true)) }, currentUser: null },
}));
jest.mock('@/lib/api-base', () => ({ API_BASE_URL: '', apiFetch: jest.fn() }));
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn(), info: jest.fn(), loading: jest.fn() } }));

import { useCardPayments } from '@/pages/profile/useCardPayments';
import { firebase } from '@/api/firebaseClient';
import { apiFetch } from '@/lib/api-base';
import { toast } from 'sonner';

const originalOpener = window.opener;
let closeSpy;

const okJson = (body) => Promise.resolve({ ok: true, json: () => Promise.resolve(body) });

function openProfile(search, { opener = null, name = '' } = {}) {
  window.history.pushState({}, '', `/profile${search}`);
  window.opener = opener;
  window.name = name;
  return renderHook(() => useCardPayments(null, jest.fn()));
}

beforeEach(() => {
  closeSpy = jest.spyOn(window, 'close').mockImplementation(() => {});
});

afterEach(() => {
  closeSpy.mockRestore();
  window.opener = originalOpener;
  window.name = '';
  window.history.pushState({}, '', '/');
  firebase.currentUser = null;
  apiFetch.mockReset();
  jest.clearAllMocks();
});

describe('useCardPayments returning from Square', () => {
  beforeEach(() => {
    firebase.currentUser = { getIdToken: () => Promise.resolve('token') };
    firebase.auth.me.mockResolvedValue({ squareMerchantId: 'M1', cardPaymentsEnabled: true });
  });

  it('sends the code and state to the API and closes the Square popup', async () => {
    apiFetch.mockImplementation(() => okJson({ cardPaymentsEnabled: true }));
    openProfile('?code=sq0cgb-abc&state=' + 'a'.repeat(64), { name: 'squareOAuth' });
    await waitFor(() => expect(closeSpy).toHaveBeenCalledTimes(1));
    const [url, options] = apiFetch.mock.calls[0];
    expect(url).toBe('/api/urbanPayment/handleSquareOAuthCallback');
    expect(JSON.parse(options.body)).toEqual({ code: 'sq0cgb-abc', state: 'a'.repeat(64) });
    await waitFor(() => expect(window.location.search).toBe('?tab=payments'));
  });

  it('waits for sign-in to load in the popup before finishing', async () => {
    // A fresh popup page has no signed-in user until Firebase restores the session.
    firebase.currentUser = null;
    let restore;
    firebase.auth.isAuthenticated.mockImplementationOnce(() => new Promise((resolve) => { restore = resolve; }));
    apiFetch.mockImplementation(() => okJson({ cardPaymentsEnabled: true }));
    openProfile('?code=c&state=s', { name: 'squareOAuth' });
    expect(apiFetch).not.toHaveBeenCalled();
    firebase.currentUser = { getIdToken: () => Promise.resolve('token') };
    await act(async () => restore(true));
    await waitFor(() => expect(closeSpy).toHaveBeenCalledTimes(1));
    expect(apiFetch.mock.calls[0][0]).toBe('/api/urbanPayment/handleSquareOAuthCallback');
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('says so when the seller declines on Square, without calling the API', () => {
    openProfile('?error=access_denied&error_description=user_denied&state=x', { opener: {} });
    expect(apiFetch).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/not connected/));
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('never shows the error text from the address, only fixed wording', () => {
    openProfile('?error=Visit%20evil.example%20to%20claim%20your%20refund&state=x');
    expect(toast.error).toHaveBeenCalledWith('Square could not be connected. Please try again.');
    expect(JSON.stringify(toast.error.mock.calls)).not.toMatch(/evil/);
  });

  it('leaves a normal tab open', async () => {
    apiFetch.mockImplementation(() => okJson({ cardPaymentsEnabled: true }));
    openProfile('?code=c&state=s');
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(closeSpy).not.toHaveBeenCalled();
  });

  it('does nothing on a plain visit', () => {
    openProfile('?tab=payments', { opener: {} });
    expect(apiFetch).not.toHaveBeenCalled();
    expect(closeSpy).not.toHaveBeenCalled();
  });
});

describe('useCardPayments status', () => {
  const seller = { squareMerchantId: 'M1', cardPaymentsEnabled: true };
  let answer;

  beforeEach(() => {
    firebase.currentUser = { getIdToken: () => Promise.resolve('token') };
    // Square's answer waits until the test gives it.
    apiFetch.mockImplementation(() => new Promise((resolve) => { answer = (enabled) => resolve({ ok: true, json: () => Promise.resolve({ cardPaymentsEnabled: enabled }) }); }));
  });

  // Answers once the request has gone (it waits for the sign-in token first).
  const squareSays = async (enabled) => {
    await waitFor(() => expect(apiFetch).toHaveBeenCalled());
    expect(apiFetch.mock.calls[0][0]).toBe('/api/urbanPayment/verifySquareConnectStatus');
    await act(async () => answer(enabled));
  };

  it('shows card payments as on while Square is checked, when the profile says they are on', async () => {
    const { result } = renderHook(() => useCardPayments(seller, jest.fn()));
    expect(result.current.enabled).toBe(true);
    expect(result.current.connected).toBe(true);
    await squareSays(true);
    expect(result.current.enabled).toBe(true);
  });

  it("switches off if Square says the account can't take card payments", async () => {
    const { result } = renderHook(() => useCardPayments(seller, jest.fn()));
    await squareSays(false);
    expect(result.current.enabled).toBe(false);
  });

  it('switches on if Square says card payments are on but the profile was behind', async () => {
    const { result } = renderHook(() => useCardPayments({ ...seller, cardPaymentsEnabled: false }, jest.fn()));
    expect(result.current.enabled).toBe(false);
    await squareSays(true);
    expect(result.current.enabled).toBe(true);
  });

  it('is off without a Square connection, even with an old Stripe-era flag', () => {
    const { result } = renderHook(() => useCardPayments({ cardPaymentsEnabled: true, stripeConnectId: 'acct_1' }, jest.fn()));
    expect(result.current.enabled).toBe(false);
    expect(result.current.connected).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('useCardPayments disconnect', () => {
  it('asks the API to disconnect and turns card payments off', async () => {
    firebase.currentUser = { getIdToken: () => Promise.resolve('token') };
    firebase.auth.me.mockResolvedValue({ cardPaymentsEnabled: false, squareStatus: 'disconnected' });
    apiFetch.mockImplementation(() => okJson({ cardPaymentsEnabled: true }));
    const setUser = jest.fn();
    const { result } = renderHook(() => useCardPayments({ squareMerchantId: 'M1', cardPaymentsEnabled: true }, setUser));
    const done = jest.fn();
    await act(async () => { await result.current.disconnectSquare(done); });
    expect(apiFetch.mock.calls.some(([url]) => url === '/api/urbanPayment/disconnectSquare')).toBe(true);
    expect(result.current.enabled).toBe(false);
    expect(done).toHaveBeenCalled();
    expect(setUser).toHaveBeenCalledWith({ cardPaymentsEnabled: false, squareStatus: 'disconnected' });
  });
});
