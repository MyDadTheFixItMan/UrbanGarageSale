import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

import OAuthButtons, { ENABLED_PROVIDERS, visibleProviders } from '@/pages/login/OAuthButtons';
import { isIosApp } from '@/lib/nativeApp';

jest.mock('@/api/firebaseClient', () => ({ firebase: { auth: {} } }));
jest.mock('@/lib/nativeApp', () => ({ SHOW_APPLE_SIGN_IN_IN_APP: false, isIosApp: jest.fn(() => false) }));

describe('visibleProviders', () => {
  it('shows the website only the providers turned on for it', () => {
    expect(visibleProviders({ iosApp: false, appleInApp: true })).toEqual(ENABLED_PROVIDERS);
    expect(ENABLED_PROVIDERS).not.toContain('apple');
  });

  it("leaves Apple out of the iPhone app until the owner's switch is on", () => {
    expect(visibleProviders({ iosApp: true, appleInApp: false })).toEqual(ENABLED_PROVIDERS);
  });

  it('puts Apple first in the iPhone app once the switch is on', () => {
    expect(visibleProviders({ iosApp: true, appleInApp: true })).toEqual(['apple', ...ENABLED_PROVIDERS]);
  });
});

describe('OAuthButtons', () => {
  it('shows Google and no Apple button, on the website and in the app while the switch is off', () => {
    render(<OAuthButtons onSelect={() => {}} label="Or continue with" />);
    expect(screen.getByRole('button', { name: 'Google' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Apple/ })).not.toBeInTheDocument();

    isIosApp.mockReturnValue(true);
    render(<OAuthButtons onSelect={() => {}} label="Or continue with" />);
    expect(screen.queryByRole('button', { name: /Apple/ })).not.toBeInTheDocument();
  });
});

describe('OAuthButtons while a sign-in runs', () => {
  it('ignores a second tap until the first sign-in has finished', async () => {
    isIosApp.mockReturnValue(false);
    let finish;
    const onSelect = jest.fn(() => new Promise((resolve) => { finish = resolve; }));
    render(<OAuthButtons onSelect={onSelect} label="Or continue with" />);
    const google = screen.getByRole('button', { name: 'Google' });

    fireEvent.click(google);
    fireEvent.click(google);
    expect(onSelect).toHaveBeenCalledTimes(1);

    await act(async () => finish());
    fireEvent.click(google);
    expect(onSelect).toHaveBeenCalledTimes(2);
  });
});
