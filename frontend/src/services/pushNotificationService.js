import { app, messaging } from '../config/firebase.js';
import { getToken, onMessage, deleteToken } from 'firebase/messaging';
import { apiRequest } from '../api/http.js';
import { store } from '../store/index.js';

const VAPID_KEY = import.meta.env.VITE_FIREBASE_VAPID_KEY;

// ---------------------------------------------------------------------------
// Flutter wrapper (flutter_inappwebview) native push bridge
//
// Android WebView has no Web Push support, so a web FCM token can never wake a
// closed app. Inside the Flutter wrapper we instead ask the native side for its
// firebase_messaging token (handler "getFcmToken") and register that with the
// backend as an "android" token. Native FCM delivers even when the app is killed.
// ---------------------------------------------------------------------------
const NATIVE_TOKEN_KEY = 'fcm_token_native';
const FLUTTER_UA_MARKER = /A2ZFlutterApp/i;

// The ONLY two backend routes for push tokens (web + Android APK):
//   save   -> requires the logged-in user's JWT (sent automatically by apiRequest)
//   remove -> no login needed; deletes the token from every account
const TOKEN_SAVE_PATH = '/notifications/token';
const TOKEN_REMOVE_PATH = '/notifications/remove-token';

function isLoggedIn() {
  return Boolean(store.getState()?.auth?.token);
}

function removeTokensOnServer(tokens) {
  const list = [...new Set((tokens || []).filter(Boolean))];
  if (!list.length) return Promise.resolve();
  return apiRequest(TOKEN_REMOVE_PATH, { method: 'POST', body: { tokens: list }, skipAuth: true })
    .catch((err) => console.warn('[PUSH] Token removal request failed:', err?.message || err));
}

let flutterBridgeReady = false;
if (typeof window !== 'undefined') {
  window.addEventListener('flutterInAppWebViewPlatformReady', () => {
    flutterBridgeReady = true;
  });
}

export function isFlutterWrapper() {
  if (typeof window === 'undefined') return false;
  return (
    Boolean(window.flutter_inappwebview) ||
    (typeof navigator !== 'undefined' && FLUTTER_UA_MARKER.test(navigator.userAgent || ''))
  );
}

/** True when it is safe to sync a push token without prompting the user. */
export function canAutoSyncPushToken() {
  if (isFlutterWrapper()) return true;
  return typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted';
}

function waitForFlutterBridge(timeoutMs = 8000) {
  return new Promise((resolve) => {
    const hasHandler = () => Boolean(window.flutter_inappwebview?.callHandler);
    if (flutterBridgeReady && hasHandler()) return resolve(true);

    let timer = null;
    const onReady = () => {
      flutterBridgeReady = true;
      cleanup();
      resolve(hasHandler());
    };
    const cleanup = () => {
      window.removeEventListener('flutterInAppWebViewPlatformReady', onReady);
      if (timer) clearTimeout(timer);
    };
    window.addEventListener('flutterInAppWebViewPlatformReady', onReady);
    // The ready event may already have fired before this module loaded.
    timer = setTimeout(() => {
      cleanup();
      resolve(hasHandler());
    }, hasHandler() ? 300 : timeoutMs);
  });
}

async function getNativeFcmToken() {
  const ready = await waitForFlutterBridge();
  if (!ready) {
    console.warn('[PUSH][Flutter] Native bridge not available; cannot fetch native FCM token.');
    return null;
  }
  try {
    const token = await window.flutter_inappwebview.callHandler('getFcmToken');
    return typeof token === 'string' && token.trim() ? token.trim() : null;
  } catch (err) {
    console.warn('[PUSH][Flutter] getFcmToken handler failed:', err?.message || err);
    return null;
  }
}

async function registerNativeFCMToken(forceUpdate = false) {
  // Never attach a device to an account unless someone is logged in.
  if (!isLoggedIn()) return null;
  const currentUserId = store.getState()?.auth?.user?._id;
  const syncedKey = `fcm_synced_native_${currentUserId || 'anon'}`;

  const token = await getNativeFcmToken();
  // The user may have logged out while we waited for the bridge.
  if (!token || !isLoggedIn()) return null;

  if (!forceUpdate && sessionStorage.getItem(syncedKey) === token) {
    return token;
  }

  // If the native token rotated, drop the old one first.
  const previousToken = localStorage.getItem(NATIVE_TOKEN_KEY);
  if (previousToken && previousToken !== token) {
    await removeTokensOnServer([previousToken]);
  }

  console.log(`[PUSH][Flutter] Syncing native FCM token for user ${currentUserId || 'unknown'}...`);
  const response = await apiRequest(TOKEN_SAVE_PATH, {
    method: 'POST',
    body: { token, platform: 'android' },
  });

  if (response?.success) {
    localStorage.setItem(NATIVE_TOKEN_KEY, token);
    sessionStorage.setItem(syncedKey, token);
    console.log('[PUSH][Flutter] Native FCM token registered with backend.');
    return token;
  }
  console.warn('[PUSH][Flutter] Failed to register native FCM token:', response?.message);
  return null;
}

// Check current notification permission status
export function getNotificationPermissionStatus() {
  if (!('Notification' in window)) return 'unsupported';
  return Notification.permission; // 'granted' | 'denied' | 'default'
}

// Request notification permission from browser
export async function requestNotificationPermission() {
  if ('Notification' in window) {
    try {
      const permission = await Notification.requestPermission();
      console.log('[PUSH] Permission requested, result:', permission);
      return permission === 'granted';
    } catch (err) {
      console.warn('[PUSH] Error requesting notification permission:', err);
      return false;
    }
  }
  return false;
}

// Register service worker explicitly with ready assurance
export async function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    try {
      const registration = await navigator.serviceWorker.register('/firebase-messaging-sw.js', {
        scope: '/'
      });
      // Wait until active/ready
      await navigator.serviceWorker.ready;
      return registration;
    } catch (error) {
      console.error('[PUSH] Service Worker registration failed:', error);
      throw error;
    }
  } else {
    throw new Error('Service Workers are not supported in this browser');
  }
}

// Get FCM token with optional forceRefresh
export async function getFCMToken(forceRefresh = false) {
  if (!messaging) {
    console.error('[PUSH] Firebase messaging is not initialized');
    return null;
  }
  try {
    const registration = await registerServiceWorker();
    
    try {
      await registration.update();
    } catch (e) {
      // SW update failure is non-fatal
    }

    if (forceRefresh) {
      try {
        console.log('[PUSH] Force refresh requested: purging cached FCM token from browser...');
        await deleteToken(messaging);
      } catch (delErr) {
        console.warn('[PUSH] deleteToken non-fatal notice:', delErr?.message);
      }
    }

    const cleanVapidKey = (VAPID_KEY || '').trim();
    const token = await getToken(messaging, {
      vapidKey: cleanVapidKey || undefined,
      serviceWorkerRegistration: registration
    });

    if (token) {
      console.log('[PUSH] FCM Token successfully generated');
      return token;
    } else {
      console.warn('[PUSH] No FCM token available from getToken');
      return null;
    }
  } catch (error) {
    console.error('[PUSH] Error getting FCM token:', error);
    throw error;
  }
}

// Register FCM token with backend
export async function registerFCMToken(forceUpdate = false) {
  try {
    const state = store.getState();
    if (!state?.auth?.token) {
      console.log('[PUSH] User not authenticated, skipping FCM registration');
      return null;
    }

    // Inside the Flutter wrapper, use the native firebase_messaging token instead of Web Push.
    if (isFlutterWrapper()) {
      return await registerNativeFCMToken(forceUpdate);
    }

    if (!('Notification' in window)) {
      console.warn('[PUSH] Notifications not supported in this browser');
      return null;
    }

    if (Notification.permission !== 'granted') {
      if (forceUpdate) {
        const granted = await requestNotificationPermission();
        if (!granted) {
          console.warn('[PUSH] Browser notification permission was not granted.');
          return null;
        }
      } else {
        // If not forceUpdate and permission not yet granted, do not prompt spontaneously
        return null;
      }
    }

    const currentUserId = state?.auth?.user?._id;
    const savedToken = localStorage.getItem('fcm_token_web');
    const isAlreadySynced = currentUserId && sessionStorage.getItem(`fcm_synced_${currentUserId}`);

    if (forceUpdate) {
      localStorage.removeItem('fcm_token_web');
      if (currentUserId) {
        sessionStorage.removeItem(`fcm_synced_${currentUserId}`);
      }
    } else if (isAlreadySynced && savedToken) {
      // Already verified and linked to backend in this browser session
      return savedToken;
    }

    let token = null;
    try {
      token = await getFCMToken(forceUpdate);
    } catch (swErr) {
      console.warn('[PUSH] getFCMToken error:', swErr?.message || swErr);
    }

    if (!token && !forceUpdate && savedToken) {
      token = savedToken;
    }

    if (!token || typeof token !== 'string' || !token.trim()) {
      console.warn('[PUSH] Could not retrieve valid FCM token from Firebase.');
      return null;
    }

    token = token.trim();
    // The user may have logged out while the token was being fetched.
    if (!isLoggedIn()) return null;

    // A token from the Firebase JS SDK is ALWAYS a Web Push token, even in Chrome on an
    // Android phone, so it is registered as 'web' (it needs the webpush payload, not android).
    const detectedPlatform = 'web';

    console.log(`[PUSH] Syncing FCM token to backend for user ${currentUserId || 'unknown'} (platform: ${detectedPlatform})...`);
    const response = await apiRequest(TOKEN_SAVE_PATH, {
      method: 'POST',
      body: { token, platform: detectedPlatform },
    });

    if (response?.success) {
      localStorage.setItem('fcm_token_web', token);
      localStorage.setItem('fcm_token_platform', detectedPlatform);
      if (currentUserId) {
        sessionStorage.setItem(`fcm_synced_${currentUserId}`, token);
        localStorage.setItem(`fcm_synced_user_${currentUserId}`, token);
      }
      console.log(`[PUSH] FCM token registered with backend successfully for user ${currentUserId} (${detectedPlatform})`);
      return token;
    } else {
      console.warn('[PUSH] Failed to register FCM token with backend:', response?.message);
      return null;
    }
  } catch (error) {
    console.warn('[PUSH] FCM token registration skipped or failed:', error?.message || error);
    return null;
  }
}

function clearLocalTokenState() {
  try {
    localStorage.removeItem('fcm_token_web');
    localStorage.removeItem('fcm_token_platform');
    localStorage.removeItem(NATIVE_TOKEN_KEY);
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key && key.startsWith('fcm_synced_user_')) localStorage.removeItem(key);
    }
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key && key.startsWith('fcm_synced_')) sessionStorage.removeItem(key);
    }
  } catch {}
}

let unregisterInFlight = null;

/**
 * Logout: detach this device from push notifications (standard production flow).
 *  1. Collect every token this device may be registered with (web + native, recorded + live).
 *  2. Delete them on the server (POST /notifications/remove-token; no login needed).
 *  3. Invalidate the token at Firebase itself, so even a copy left anywhere can never deliver:
 *     web -> deleteToken(); APK -> native "deleteFcmToken" bridge handler (if the app has it).
 *  4. Clear local caches so the next login registers a fresh token.
 * Returns the tokens it removed. Safe to call several times at once.
 */
export function unregisterFCMToken() {
  if (unregisterInFlight) return unregisterInFlight;
  unregisterInFlight = (async () => {
    const tokens = new Set();
    try {
      const web = localStorage.getItem('fcm_token_web');
      if (web) tokens.add(web);
      const native = localStorage.getItem(NATIVE_TOKEN_KEY);
      if (native) tokens.add(native);
    } catch {}

    const inFlutter = isFlutterWrapper();
    if (inFlutter) {
      // The recorded token can differ from the live one (storage cleared / token rotated).
      const live = await getNativeFcmToken().catch(() => null);
      if (live) tokens.add(live);
    }

    await removeTokensOnServer([...tokens]);

    if (inFlutter) {
      try {
        await window.flutter_inappwebview?.callHandler?.('deleteFcmToken');
      } catch {
        // Older APKs don't have this handler; the server-side removal above is what matters.
      }
    } else if (messaging && localStorage.getItem('fcm_token_web')) {
      await deleteToken(messaging).catch(() => {});
    }

    clearLocalTokenState();
    return [...tokens];
  })().finally(() => {
    unregisterInFlight = null;
  });
  return unregisterInFlight;
}

// Send test push notification to the logged-in user
export async function sendTestNotification() {
  const token = await registerFCMToken(true);
  if (!token) {
    throw new Error('Please enable browser notification permissions in your browser address bar to receive push notifications.');
  }

  const response = await apiRequest('/fcm-tokens/test', {
    method: 'POST',
  });
  return response;
}

const DESKTOP_DEDUPE_MS = 15000;
const recentDesktopNotifications = new Map();

// Display native OS desktop notification directly
export function showDesktopNotification({
  title,
  body,
  icon = '/logo.png',
  link = '/',
  tag = 'a2z-alert',
  sound = '/alert.mp3',
  vibrate = [500, 200, 500, 200, 500, 200, 800],
  requireInteraction = true,
  playAlert = false,
}) {
  if (!('Notification' in window) || Notification.permission !== 'granted') {
    return null;
  }
  if (!isLoggedIn()) return null;

  // Background tab: the service worker already shows the FCM push for this event, so a
  // socket-driven banner here would be a duplicate.
  if (document.visibilityState === 'hidden' && localStorage.getItem('fcm_token_web')) {
    return null;
  }

  // Socket event + FCM foreground message can describe the same alert; show it once.
  const dedupeKey = `${title}|${body}`;
  const now = Date.now();
  for (const [key, at] of recentDesktopNotifications) {
    if (now - at > DESKTOP_DEDUPE_MS) recentDesktopNotifications.delete(key);
  }
  if (recentDesktopNotifications.has(dedupeKey)) return null;
  recentDesktopNotifications.set(dedupeKey, now);

  try {
    if (playAlert) {
      import('../utils/bookingSound.js').then(({ playBookingAlertSound }) => {
        playBookingAlertSound();
      }).catch(() => {});
    }

    const notif = new Notification(title || 'A2Z Service Hub', {
      body: body || '',
      icon: icon || '/logo.png',
      badge: '/logo.png',
      tag,
      renotify: true,
      sound,
      silent: false,
      vibrate,
      requireInteraction,
      data: { link },
    });
    notif.onclick = (e) => {
      e.preventDefault();
      window.focus();
      if (link && window.location.pathname !== link) {
        window.location.href = link;
      }
    };
    return notif;
  } catch (err) {
    console.warn('[PUSH] Native desktop notification display warning:', err);
    return null;
  }
}

// Setup foreground notification handler
export function setupForegroundNotificationHandler(handler) {
  if (!messaging) return () => {};
  return onMessage(messaging, (payload) => {
    console.log('[PUSH] Foreground message received:', payload);
    // A push that reaches a logged-out page is stale (token removal still in flight): ignore it.
    if (!isLoggedIn()) return;

    const rawType = (payload?.data?.type || '').toUpperCase();
    const isBookingAlert =
      rawType === 'NEW_BOOKING' ||
      rawType === 'BOOKING_RECEIVED' ||
      rawType === 'NEW_BROADCAST_JOB' ||
      rawType === 'BOOKING_REBROADCASTING' ||
      rawType === 'NEW_BOOKING_ADMIN';

    // Show system notification banner even in foreground if user is in another tab or minimized
    if ('Notification' in window && Notification.permission === 'granted') {
      try {
        const title = payload?.notification?.title || payload?.data?.title || (isBookingAlert ? 'New Booking Received! ⚡' : 'A2Z Service Hub');
        const body = payload?.notification?.body || payload?.data?.body || (isBookingAlert ? 'You have received a new booking.' : 'You have a new update.');
        const icon = payload?.notification?.icon || payload?.notification?.imageUrl || '/logo.png';
        const link = payload?.data?.link || (isBookingAlert && payload?.data?.bookingId ? `/serviceprovider?incoming_booking=${payload.data.bookingId}` : (payload?.data?.bookingId ? `/user/tracking/${payload.data.bookingId}` : '/'));

        showDesktopNotification({
          title,
          body,
          icon,
          link,
          tag: payload?.data?.bookingId ? `booking-${payload.data.bookingId}` : (payload?.data?.type || 'a2z-push'),
          playAlert: isBookingAlert,
        });
      } catch (e) {
        console.warn('[PUSH] Could not show system notification in foreground:', e);
      }
    }

    if (handler) {
      handler(payload);
    }
  });
}

// Initialize push notifications (call this on app load)
let nativeTokenListenerAttached = false;

export async function initializePushNotifications() {
  if (isFlutterWrapper()) {
    // Service-worker Web Push cannot work inside Android WebView; use the native bridge.
    if (!nativeTokenListenerAttached) {
      nativeTokenListenerAttached = true;
      // Flutter dispatches this when firebase_messaging rotates the token (onTokenRefresh).
      window.addEventListener('a2z-native-fcm-token', () => {
        // Token rotated: re-register only while logged in (registerNativeFCMToken checks too).
        if (!isLoggedIn()) return;
        registerNativeFCMToken(true).catch((e) => console.warn('[PUSH][Flutter] Token refresh sync failed:', e));
      });
    }
    registerFCMToken(false).catch((e) => console.warn('[PUSH][Flutter] Auto-sync skipped:', e));
    return;
  }

  try {
    await registerServiceWorker();
    // If permission was already granted previously, auto-sync token with backend
    if ('Notification' in window && Notification.permission === 'granted') {
      registerFCMToken(false).catch((e) => console.warn('[PUSH] Auto-sync skipped:', e));
    }
  } catch (error) {
    console.warn('[PUSH] Error initializing push notifications:', error);
  }
}
