import {
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  verifyPasswordResetCode,
  confirmPasswordReset,
  RecaptchaVerifier,
  getMultiFactorResolver,
  multiFactor,
  PhoneMultiFactorGenerator,
  sendEmailVerification,
  PhoneAuthProvider,
  updatePassword,
  reauthenticateWithCredential,
  EmailAuthProvider,
  GoogleAuthProvider,
  FacebookAuthProvider,
  OAuthProvider,
  signInWithPopup,
  signInWithCredential,
  updateProfile as updateAuthProfile
} from 'firebase/auth';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { API_BASE_URL, apiFetch } from '@/lib/api-base';
import { auth, authRecaptchaReady, db, isDevelopment } from './app';
import {
  normalizePhone,
  smsErrorMessage,
  signUpErrorMessage,
  popupSignInErrorMessage,
  verificationCodeErrorMessage
} from './authMessages';
import { AppError, toAppError } from '@/lib/appError';
import { isNativeApp, nativeOAuthSignIn } from '@/lib/nativeApp';

const notSignedIn = () => new AppError('Please sign in and try again.', { code: 'auth/no-current-user' });
export const BROKEN_RESET_LINK = 'This password reset link has expired or has already been used. Please request a new one.';
const sessionExpired = () => new AppError('Your sign-in session expired. Please sign in again.', { code: 'auth/mfa-session-expired' });

// In-progress multi-factor sign-in / enrolment (kept in memory only, never persisted).
let pendingMfaResolver = null;
let pendingMfaVerificationId = null;
let pendingEnrollmentVerificationId = null;

// Converts Firebase's "second factor required" error into one the login page can act on.
function mfaRequiredError(error) {
  pendingMfaResolver = getMultiFactorResolver(auth, error);
  pendingMfaVerificationId = null;
  const hint = /** @type {import('firebase/auth').PhoneMultiFactorInfo | undefined} */ (
    pendingMfaResolver.hints.find((h) => h.factorId === PhoneMultiFactorGenerator.FACTOR_ID));
  return new AppError('Enter the code we text to your phone to finish signing in.', {
    code: error.code,
    details: { mfaRequired: true, phoneHint: hint?.phoneNumber || '' },
  });
}

// Asks the API to turn 2FA on or off, then refreshes the ID token so the new claim applies.
async function setTwoFactor(action) {
  const user = auth.currentUser;
  if (!user) {
    throw notSignedIn();
  }

  const token = await user.getIdToken();
  const response = await apiFetch(`${API_BASE_URL}/api/setUserClaims`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ action })
  });

  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new AppError(data.error || `Failed to ${action} 2FA. Please try again.`, { code: `api/http-${response.status}` });
  }

  await user.getIdToken(true);
}

// Google / Facebook / Apple sign-in share the same popup flow and error handling.
async function signInWithProvider(provider, providerName) {
  try {
    const result = await signInWithPopup(auth, provider);
    return result.user;
  } catch (error) {
    if (error.code === 'auth/multi-factor-auth-required') throw mfaRequiredError(error);
    throw new AppError(popupSignInErrorMessage(error, providerName), { code: error.code, cause: error });
  }
}

// In the iPhone app, Google and Apple sign in on the phone itself (Google refuses to sign in
// inside an app's web view), then the website's Firebase signs in with the token they give back.
// 2FA and the profile set-up work as for the popup.
/** @param {'google' | 'apple'} provider */
async function signInNatively(provider, providerName) {
  try {
    const { idToken, accessToken, nonce, displayName } = await nativeOAuthSignIn(provider);
    const credential = provider === 'apple'
      ? new OAuthProvider('apple.com').credential({ idToken, rawNonce: nonce })
      : GoogleAuthProvider.credential(idToken, accessToken);
    const { user } = await signInWithCredential(auth, credential);
    // Apple gives the person's name only on their first sign-in, and not in its token.
    if (displayName && !user.displayName) {
      await updateAuthProfile(user, { displayName }).catch((e) => console.warn('Name not saved:', e.message));
    }
    return user;
  } catch (error) {
    if (error.code === 'auth/multi-factor-auth-required') throw mfaRequiredError(error);
    throw new AppError(popupSignInErrorMessage(error, providerName), { code: error.code, cause: error });
  }
}

function clearRecaptchaElement(element) {
  while (element.firstChild) {
    element.removeChild(element.firstChild);
  }
  element.innerHTML = '';
  element.style.display = 'none'; // Keep hidden for invisible reCAPTCHA
}

// The current invisible reCAPTCHA verifier for SMS codes (one per page).
let recaptchaVerifier = null;

function clearRecaptchaVerifier() {
  if (recaptchaVerifier) {
    try {
      recaptchaVerifier.clear();
    } catch (e) {
      console.log('ℹ Info clearing previous reCAPTCHA:', e.message);
    }
    recaptchaVerifier = null;
  }
}

// Google's reply to an SMS send normally takes a few seconds. If reCAPTCHA never answers, the
// send would wait forever, so give up and let the person press Resend.
export const SMS_SEND_TIMEOUT_MS = 30000;

function withSendTimeout(promise) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new AppError(
      'Sending the code is taking too long. Please press Resend, or go back and sign in again.',
      { code: 'auth/sms-send-timeout' }
    )), SMS_SEND_TIMEOUT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// True when the project makes every SMS send pass reCAPTCHA Enterprise (ENFORCE). Then Firebase
// never uses the older invisible reCAPTCHA (v2), so its script needn't load at all. In AUDIT or
// OFF it is still the fallback. Reads Firebase's cached copy of the project setting.
function phoneUsesEnterpriseOnly() {
  try {
    return /** @type {any} */ (auth)._getRecaptchaConfig?.()?.getProviderEnforcementState?.('PHONE_PROVIDER') === 'ENFORCE';
  } catch {
    return false;
  }
}

// A fresh verifier for every send, the first one included. Reusing the one prepareRecaptcha
// rendered when the page opened made the first code fail to arrive on phones while Resend,
// which always got a fresh one, worked. Google's script is already loaded by then, so this is
// still quick.
function recaptchaFor(elementId) {
  return firebaseAuth.setupRecaptcha(elementId);
}

// Authentication functions
export const firebaseAuth = {
  // Login with email and password
  login: async (email, password) => {
    try {
      const userCredential = await signInWithEmailAndPassword(auth, email, password);
      return userCredential.user;
    } catch (error) {
      if (error.code === 'auth/multi-factor-auth-required') throw mfaRequiredError(error);
      throw toAppError(error, 'Sign in failed. Please try again.');
    }
  },

  // Sign up new user
  signUp: async (email, password) => {
    try {
      const userCredential = await createUserWithEmailAndPassword(auth, email, password);
      // Firebase requires a verified email before 2FA (SMS) can be enrolled.
      await sendEmailVerification(userCredential.user).catch((e) => console.warn('Verification email not sent:', e.message));
      return userCredential.user;
    } catch (error) {
      throw new AppError(signUpErrorMessage(error), { code: error.code, cause: error });
    }
  },

  // Logout
  logout: async () => {
    try {
      await signOut(auth);
    } catch (error) {
      throw toAppError(error, 'Sign out failed. Please try again.');
    }
  },

  signInWithGoogle: () => (isNativeApp()
    ? signInNatively('google', 'Google')
    : signInWithProvider(new GoogleAuthProvider(), 'Google')),

  signInWithFacebook: () => {
    const provider = new FacebookAuthProvider();
    provider.addScope('email');
    return signInWithProvider(provider, 'Facebook');
  },

  signInWithApple: () => {
    if (isNativeApp()) return signInNatively('apple', 'Apple');
    const provider = new OAuthProvider('apple.com');
    provider.addScope('email');
    provider.addScope('name');
    return signInWithProvider(provider, 'Apple');
  },

  // Get current user
  getCurrentUser: () => {
    return auth.currentUser;
  },

  // Check if authenticated
  isAuthenticated: async () => {
    return new Promise((resolve) => {
      const unsubscribe = onAuthStateChanged(auth, (user) => {
        unsubscribe(); // Immediately unsubscribe after first check
        resolve(!!user);
      });
    });
  },

  // Get current user data
  me: async () => {
    // Pages ask for this as soon as they draw, so wait until Firebase has restored the session.
    await auth.authStateReady();
    const user = auth.currentUser;
    if (!user) {
      throw notSignedIn();
    }

    let unavailable = false;
    try {
      // Get user profile from Firestore
      const userSnap = await getDoc(doc(db, 'users', user.uid));
      if (userSnap.exists()) {
        return {
          id: user.uid,
          email: user.email,
          ...userSnap.data()
        };
      }
    } catch (error) {
      // Don't block app if Firestore is temporarily unavailable
      console.warn('⚠️ Could not fetch user profile from Firestore:', error.message);
      unavailable = true;
    }

    // Return auth user data even if Firestore fails
    // This allows the app to function while Firestore reconnects. profile_unavailable tells
    // the header not to ask for missing profile details that may just not have loaded.
    return {
      id: user.uid,
      email: user.email,
      full_name: user.displayName || '',
      role: 'user',
      phone_verified: false,
      ...(unavailable ? { profile_unavailable: true } : {}),
    };
  },

  // Listen to auth state changes
  onAuthStateChanged: (callback) => {
    return onAuthStateChanged(auth, callback);
  },

  // Update user profile
  updateProfile: async (data) => {
    const user = auth.currentUser;
    if (!user) {
      throw notSignedIn();
    }

    if (!data || Object.keys(data).length === 0) {
      console.warn('⚠️ updateProfile called with empty data');
      return;
    }

    try {
      // Use setDoc with merge to create or update
      await setDoc(doc(db, 'users', user.uid), data, { merge: true });
    } catch (error) {
      console.error('❌ Error updating profile:', error.code, error.message);
      throw error;
    }
  },

  // Send password reset email
  resetPassword: async (email) => {
    try {
      await sendPasswordResetEmail(auth, email);
    } catch (error) {
      // Don't reveal whether the email has an account (Firebase's email enumeration
      // protection does the same server-side once it is on).
      if (error.code === 'auth/user-not-found') return;
      throw toAppError(error, 'Could not send the reset email. Please try again.');
    }
  },

  // Checks a reset link before the new password is typed. Resolves to true if it can still be used.
  isPasswordResetCodeValid: async (code) => {
    try {
      await verifyPasswordResetCode(auth, code);
      return true;
    } catch (error) {
      if (error.code === 'auth/invalid-action-code' || error.code === 'auth/expired-action-code') return false;
      throw toAppError(error, 'Could not check the reset link. Please try again.');
    }
  },

  // Verify password reset code and confirm new password
  confirmPasswordResetCode: async (code, newPassword) => {
    try {
      // Verify the code is valid and get the email
      const email = await verifyPasswordResetCode(auth, code);
      await confirmPasswordReset(auth, code, newPassword);
      return email;
    } catch (error) {
      if (error.code === 'auth/invalid-action-code' || error.code === 'auth/expired-action-code') {
        throw new AppError(BROKEN_RESET_LINK, { code: error.code, cause: error });
      }
      throw error.code === 'auth/password-does-not-meet-requirements' || error.code === 'auth/weak-password'
        ? new AppError(signUpErrorMessage(error), { code: error.code, cause: error })
        : toAppError(error, 'Password reset failed. Please try again.');
    }
  },

  // Change password (requires current password)
  changePassword: async (currentPassword, newPassword) => {
    const user = auth.currentUser;
    if (!user || !user.email) {
      throw notSignedIn();
    }

    try {
      // Reauthenticate user with current password
      const credential = EmailAuthProvider.credential(user.email, currentPassword);
      await reauthenticateWithCredential(user, credential);
      await updatePassword(user, newPassword);
    } catch (error) {
      if (error.code === 'auth/wrong-password' || error.code === 'auth/invalid-credential') {
        throw new AppError('Current password is incorrect', { code: error.code, cause: error });
      }
      if (error.code === 'auth/password-does-not-meet-requirements' || error.code === 'auth/weak-password') {
        throw new AppError(signUpErrorMessage(error), { code: error.code, cause: error });
      }
      throw toAppError(error, 'Password change failed. Please try again.');
    }
  },

  // Initialize reCAPTCHA verifier
  setupRecaptcha: (elementId) => {
    return new Promise((resolve, reject) => {
      const element = document.getElementById(elementId);
      if (!element) {
        reject(new Error(`reCAPTCHA container element with id "${elementId}" not found`));
        return;
      }

      clearRecaptchaVerifier();
      clearRecaptchaElement(element);

      // Google's reCAPTCHA remembers every element it has rendered into, even after it's
      // emptied, and refuses a second render there ("reCAPTCHA has already been rendered in
      // this element"). So each verifier gets a brand-new child element, or every send after
      // the first on a page (Resend, a second sign-in) would fail.
      const host = document.createElement('div');
      element.appendChild(host);

      try {
        // Firebase's invisible reCAPTCHA for phone/SMS auth needs no site key of our own.
        // In development with appVerificationDisabledForTesting=true, Firebase skips reCAPTCHA
        // validation but the verifier object is still required.
        const verifier = new RecaptchaVerifier(auth, host, {
          size: 'invisible',
          'expired-callback': () => {
            console.log('⚠️ reCAPTCHA expired');
          },
          'error-callback': (error) => {
            console.error('❌ reCAPTCHA error:', error);
          }
        });

        recaptchaVerifier = verifier;
        resolve(verifier);
      } catch (error) {
        console.error('❌ Failed to create reCAPTCHA verifier', isDevelopment ? '(dev mode):' : ':', error.message);
        recaptchaVerifier = null;
        reject(error);
      }
    });
  },

  // Loads Google's reCAPTCHA script before it's needed, so pressing Send doesn't wait for it to
  // download. Call once the element is on the page. The verifier rendered here only loads the
  // script; each send sets up its own (recaptchaFor). A failure here is ignored.
  prepareRecaptcha: async (elementId) => {
    try {
      await authRecaptchaReady;
      if (phoneUsesEnterpriseOnly()) return;
      const verifier = await firebaseAuth.setupRecaptcha(elementId);
      await verifier.render();
    } catch (error) {
      console.log('ℹ reCAPTCHA not loaded ahead:', error.message);
    }
  },

  // ---------- Two-factor authentication (Firebase multi-factor auth, SMS) ----------
  // Once a user enrols, Firebase itself refuses to complete sign-in (password or Google /
  // Facebook / Apple) until the SMS code is entered, so the second factor can't be skipped
  // by skipping a screen. Firestore rules and the API additionally require that the
  // current session passed the second factor before any listing or payment action.

  // True if the account has a second factor enrolled.
  is2FAEnabled: async () => {
    const user = auth.currentUser;
    return Boolean(user) && multiFactor(user).enrolledFactors.length > 0;
  },

  // True if this sign-in session completed the SMS second factor.
  hasSecondFactorSession: async () => {
    const user = auth.currentUser;
    if (!user) return false;
    const { claims } = await user.getIdTokenResult();
    return Boolean(claims.firebase?.sign_in_second_factor) && claims.two_fa_enabled === true;
  },

  // Sign-in step 2: text the code to the phone enrolled on the account.
  // Call after login() / signInWith*() threw an error with `mfaRequired: true`.
  sendMfaSignInCode: async (recaptchaElementId) => {
    if (!pendingMfaResolver) {
      throw sessionExpired();
    }
    const hint = pendingMfaResolver.hints.find((h) => h.factorId === PhoneMultiFactorGenerator.FACTOR_ID);
    if (!hint) {
      throw new AppError('No phone is enrolled for two-factor sign-in on this account.', { code: 'auth/no-phone-factor' });
    }
    const verifier = await recaptchaFor(recaptchaElementId);
    try {
      pendingMfaVerificationId = await withSendTimeout(new PhoneAuthProvider(auth).verifyPhoneNumber(
        { multiFactorHint: hint, session: pendingMfaResolver.session },
        verifier
      ));
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError(smsErrorMessage(error), { code: error.code, cause: error });
    }
  },

  // Sign-in step 3: check the SMS code. Firebase only issues the session after this succeeds.
  completeMfaSignIn: async (code) => {
    if (!pendingMfaResolver || !pendingMfaVerificationId) {
      throw sessionExpired();
    }
    try {
      const credential = PhoneAuthProvider.credential(pendingMfaVerificationId, String(code).trim());
      const result = await pendingMfaResolver.resolveSignIn(PhoneMultiFactorGenerator.assertion(credential));
      pendingMfaResolver = null;
      pendingMfaVerificationId = null;
      return result.user;
    } catch (error) {
      throw new AppError(verificationCodeErrorMessage(error, 'Verification failed'), { code: error.code, cause: error });
    }
  },

  // Firebase requires a verified email before a second factor can be enrolled.
  sendVerificationEmail: async () => {
    const user = auth.currentUser;
    if (!user) throw notSignedIn();
    try {
      await sendEmailVerification(user);
    } catch (error) {
      if (error.code === 'auth/too-many-requests') {
        throw new AppError('We have sent several emails already. Please wait a few minutes and check your junk folder.', { code: error.code, cause: error });
      }
      throw toAppError(error, 'Could not send the verification email. Please try again.');
    }
  },

  // True if the email is verified, asking Firebase rather than trusting the cached user.
  isEmailVerified: async () => {
    const user = auth.currentUser;
    if (!user) throw notSignedIn();
    await user.reload();
    return user.emailVerified;
  },

  // Enrolment step 1: text a code to the phone number being enrolled.
  startMfaEnrollment: async (phoneNumber, recaptchaElementId) => {
    const user = auth.currentUser;
    if (!user) throw notSignedIn();

    // Both take a moment, so do them together.
    const [, verifier] = await Promise.all([user.reload(), recaptchaFor(recaptchaElementId)]);
    if (!user.emailVerified) {
      throw new AppError('Please verify your email address first. Check your inbox for the verification link.', {
        code: 'auth/unverified-email',
        details: { emailNotVerified: true },
      });
    }

    const normalized = normalizePhone(phoneNumber);
    try {
      const session = await multiFactor(user).getSession();
      pendingEnrollmentVerificationId = await withSendTimeout(new PhoneAuthProvider(auth).verifyPhoneNumber(
        { phoneNumber: normalized, session },
        verifier
      ));
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (error.code === 'auth/requires-recent-login') {
        throw new AppError('For your security, please sign out and sign in again before turning on 2FA.', { code: error.code, cause: error });
      }
      throw new AppError(smsErrorMessage(error), { code: error.code, cause: error });
    }
  },

  // Enrolment step 2: confirm the code, enrol the phone, then have the server set the claim.
  // Returns { signInAgain: true } if the user must sign in again to get a 2FA session.
  finishMfaEnrollment: async (code) => {
    const user = auth.currentUser;
    if (!user) throw notSignedIn();
    if (!pendingEnrollmentVerificationId) {
      throw new AppError('Please request a new code.', { code: 'auth/no-pending-code' });
    }

    try {
      const credential = PhoneAuthProvider.credential(pendingEnrollmentVerificationId, String(code).trim());
      await multiFactor(user).enroll(PhoneMultiFactorGenerator.assertion(credential), 'Mobile');
      pendingEnrollmentVerificationId = null;
    } catch (error) {
      throw new AppError(verificationCodeErrorMessage(error, 'Could not turn on 2FA'), { code: error.code, cause: error });
    }

    await setTwoFactor('enable');
    return { signInAgain: !(await firebaseAuth.hasSecondFactorSession()) };
  },

  // Removes every enrolled second factor. Firebase may ask for a recent sign-in first.
  disable2FA: async () => {
    const user = auth.currentUser;
    if (!user) throw notSignedIn();
    try {
      for (const factor of multiFactor(user).enrolledFactors) {
        await multiFactor(user).unenroll(factor);
      }
    } catch (error) {
      if (error.code === 'auth/requires-recent-login') {
        throw new AppError('For your security, please sign out and sign in again before turning off 2FA.', { code: error.code, cause: error });
      }
      throw error;
    }
    await setTwoFactor('disable');
  },

  // Clear reCAPTCHA
  clearRecaptcha: () => {
    const element = document.getElementById('recaptcha-container');
    if (element) clearRecaptchaElement(element);
    clearRecaptchaVerifier();
  },
};
