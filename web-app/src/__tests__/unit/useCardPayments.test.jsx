import { act, renderHook, waitFor } from '@testing-library/react';

jest.mock('@/api/firebaseClient', () => ({
  firebase: { auth: { me: jest.fn() }, currentUser: null },
}));
jest.mock('@/api/firebase/entities', () => ({ AU_STATES: ['ACT', 'NSW', 'NT', 'QLD', 'SA', 'TAS', 'VIC', 'WA'] }));
jest.mock('@/lib/api-base', () => ({ API_BASE_URL: '', apiFetch: jest.fn() }));
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn(), info: jest.fn(), loading: jest.fn() } }));

import { stripeAddress, useCardPayments } from '@/pages/profile/useCardPayments';
import { firebase } from '@/api/firebaseClient';
import { apiFetch } from '@/lib/api-base';

const originalOpener = window.opener;
let closeSpy;

function openProfile(search, { opener = null, name = '' } = {}) {
  window.history.pushState({}, '', `/profile${search}`);
  window.opener = opener;
  window.name = name;
  renderHook(() => useCardPayments(null, jest.fn()));
}

beforeEach(() => {
  closeSpy = jest.spyOn(window, 'close').mockImplementation(() => {});
});

afterEach(() => {
  closeSpy.mockRestore();
  window.opener = originalOpener;
  window.name = '';
  window.history.pushState({}, '', '/');
});

describe('stripeAddress', () => {
  it('sends the suburb as the city', () => {
    expect(stripeAddress({ address: '25 Moorabool Street', suburb: 'Geelong' }).city).toBe('Geelong');
  });

  it('uses the address on the profile', () => {
    expect(stripeAddress({ address: '26 Seawind Place', state: 'VIC', postcode: '3226' }))
      .toEqual({ address: '26 Seawind Place', state: 'VIC', postcode: '3226' });
  });

  it('leaves out a state or postcode the API would reject, so Stripe asks for them', () => {
    expect(stripeAddress({ address: '1 Main St', state: 'Victoria', postcode: '32' }))
      .toEqual({ address: '1 Main St', state: undefined, postcode: undefined });
    expect(stripeAddress({})).toEqual({ address: undefined, state: undefined, postcode: undefined });
  });
});

describe('useCardPayments popup closing', () => {
  it('closes the Stripe popup when onboarding succeeds', () => {
    openProfile('?tab=payments&success=true', { opener: {} });
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('recognises the popup by name when Stripe cleared the opener', () => {
    openProfile('?tab=payments&success=true', { name: 'stripeOnboarding' });
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('leaves a normal tab open', () => {
    openProfile('?tab=payments&success=true');
    expect(closeSpy).not.toHaveBeenCalled();
  });

  it('stays open when Stripe sends the seller back to try again', () => {
    openProfile('?tab=payments', { opener: {} });
    expect(closeSpy).not.toHaveBeenCalled();
  });
});

describe('useCardPayments status', () => {
  const seller = { stripeConnectId: 'acct_1', cardPaymentsEnabled: true };
  let answer;

  beforeEach(() => {
    firebase.currentUser = { getIdToken: () => Promise.resolve('token') };
    // Stripe's answer waits until the test gives it.
    apiFetch.mockImplementation(() => new Promise((resolve) => { answer = (enabled) => resolve({ ok: true, json: () => Promise.resolve({ cardPaymentsEnabled: enabled }) }); }));
  });

  // Answers once the request has gone (it waits for the sign-in token first).
  const stripeSays = async (enabled) => {
    await waitFor(() => expect(apiFetch).toHaveBeenCalled());
    await act(async () => answer(enabled));
  };

  afterEach(() => {
    firebase.currentUser = null;
    apiFetch.mockReset();
  });

  it('shows card payments as on while Stripe is checked, when the profile says they are on', async () => {
    const { result } = renderHook(() => useCardPayments(seller, jest.fn()));
    expect(result.current.enabled).toBe(true);
    await stripeSays(true);
    expect(result.current.enabled).toBe(true);
  });

  it("switches off if Stripe says the account can't take card payments", async () => {
    const { result } = renderHook(() => useCardPayments(seller, jest.fn()));
    await stripeSays(false);
    expect(result.current.enabled).toBe(false);
  });

  it('switches on if Stripe says card payments are on but the profile was behind', async () => {
    const { result } = renderHook(() => useCardPayments({ ...seller, cardPaymentsEnabled: false }, jest.fn()));
    expect(result.current.enabled).toBe(false);
    await stripeSays(true);
    expect(result.current.enabled).toBe(true);
  });

  it('is off without a Stripe account', () => {
    const { result } = renderHook(() => useCardPayments({ cardPaymentsEnabled: true }, jest.fn()));
    expect(result.current.enabled).toBe(false);
  });
});
