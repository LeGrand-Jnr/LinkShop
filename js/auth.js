// ============================================
// AUTHENTICATION MODULE — FIREBASE
// ============================================

// Remove plain-text credentials left by the previous localStorage implementation.
const LEGACY_USERS_KEY = 'linkshop_users';
const LEGACY_USER_KEY = 'linkshop_current_user';

function firebaseAuthError(error) {
  const messages = {
    'auth/configuration-not-found': 'Firebase Authentication is not configured. Enable Email/Password sign-in in Firebase Console → Authentication → Sign-in method.',
    'auth/operation-not-allowed': 'Email/Password sign-in is disabled. Enable it in Firebase Console → Authentication → Sign-in method.',
    'auth/invalid-api-key': 'Firebase API key is invalid. Check js/firebase-config.js project values.',
    'auth/app-not-authorized': 'This domain is not authorized. Add the exact domain in Firebase Console → Authentication → Settings → Authorized domains.',
    'auth/email-already-in-use': 'This email is already registered.',
    'auth/invalid-email': 'Enter a valid email address.',
    'auth/weak-password': 'Password must be at least 8 characters.',
    'auth/user-not-found': 'No account found with this email.',
    'auth/wrong-password': 'Incorrect password.',
    'auth/invalid-credential': 'Email or password is incorrect.',
    'auth/network-request-failed': 'Network connection failed. Check your internet and try again.',
    'auth/too-many-requests': 'Too many attempts. Wait a moment and try again.'
  };
  return messages[error.code] || error.message || 'Authentication failed.';
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

async function signup(email, password, consent = null) {
  try {
    email = normalizeEmail(email);
    if (!email) return { success: false, error: 'Enter a valid email address.' };
    if (password.length < 8) return { success: false, error: 'Password must be at least 8 characters.' };
    if (!consent?.privacyPolicyAccepted || !consent?.termsAccepted) {
      return { success: false, error: 'You must accept the Privacy Policy and Terms and Conditions.' };
    }

    const credential = await withTimeout(
      firebase.auth().createUserWithEmailAndPassword(email, password),
      15000,
      'Account creation timed out. Check your connection and Firebase Authentication setup.'
    );
    const user = credential.user;

    // Prevent Firestore profile writes from blocking account creation
    withTimeout(
      firebase.firestore().collection('users').doc(user.uid).set({
        name: '',
        email: user.email,
        role: 'owner',
        privacyPolicyAccepted: Boolean(consent?.privacyPolicyAccepted),
        termsAccepted: Boolean(consent?.termsAccepted),
        legalAcceptedAt: consent?.acceptedAt || null,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      }, { merge: true }),
      5000,
      'Firestore profile write timed out.'
    ).catch(() => { });

    localStorage.removeItem(LEGACY_USER_KEY);
    localStorage.removeItem(LEGACY_USERS_KEY);
    return { success: true, user: { uid: user.uid, email: user.email } };
  } catch (error) {
    return { success: false, error: firebaseAuthError(error) };
  }
}

async function login(email, password) {
  try {
    email = normalizeEmail(email);
    if (!email || !password) return { success: false, error: 'Enter your email and password.' };

    const credential = await withTimeout(
      firebase.auth().signInWithEmailAndPassword(email, password),
      15000,
      'Login timed out. Check your connection and Firebase Authentication setup.'
    );
    const user = credential.user;
    localStorage.removeItem(LEGACY_USER_KEY);
    localStorage.removeItem(LEGACY_USERS_KEY);
    return { success: true, user: { uid: user.uid, email: user.email } };
  } catch (error) {
    return { success: false, error: firebaseAuthError(error) };
  }
}

async function sendPasswordReset(email) {
  try {
    email = normalizeEmail(email);
    if (!email) return { success: false, error: 'Enter your account email.' };
    await withTimeout(
      firebase.auth().sendPasswordResetEmail(email),
      15000,
      'Password reset email sending timed out. Check your connection and Firebase Authentication setup.'
    );
    return { success: true };
  } catch (error) {
    return { success: false, error: firebaseAuthError(error) };
  }
}

function normalizeStoreSlug(slug) {
  return String(slug || '')
    .trim().toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

async function saveStoreInfo(userId, storeName, storeSlug, whatsappNumber, orderChannel = 'whatsapp', telegramChatId = '') {
  try {
    storeName = String(storeName || '').trim();
    storeSlug = normalizeStoreSlug(storeSlug);
    if (!storeName || !storeSlug) return { success: false, error: 'Store name and URL are required.' };

    const shops = firebase.firestore().collection('shops');
    const existing = await withTimeout(
      shops.where('slug', '==', storeSlug).get(),
      15000,
      'Checking store availability timed out.'
    );
    if (!existing.empty) {
      const conflict = existing.docs.find(doc => doc.id !== userId && doc.data().ownerId !== userId);
      if (conflict) return { success: false, error: 'This store URL is already taken. Please choose another.' };
    }

    const shopId = storeSlug;
    await withTimeout(
      shops.doc(shopId).set({
        ownerId: userId,
        shopName: storeName,
        slug: storeSlug,
        description: '',
        logo: '',
        whatsappNumber: whatsappNumber || '',
        orderChannel: orderChannel === 'telegram' ? 'telegram' : 'whatsapp',
        telegramChatId: telegramChatId || '',
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      }, { merge: true }),
      15000,
      'Creating the store timed out.'
    );

    await withTimeout(
      firebase.firestore().collection('users').doc(userId).set({
        name: storeName,
        email: firebase.auth().currentUser?.email || '',
        role: 'owner',
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      }, { merge: true }),
      15000,
      'Saving the store owner profile timed out.'
    );

    return { success: true, shopId };
  } catch (error) {
    const code = error?.code || '';
    const message = String(error?.message || '');
    if (code === 'permission-denied' || message.includes('permission') || message.includes('rules')) {
      return { success: false, error: 'Firebase rejected the store write. Deploy the updated Firestore rules and confirm the Firestore database exists.' };
    }
    if (code === 'unavailable' || code === 'not-found') {
      return { success: false, error: 'Firebase database is unavailable. Confirm Firestore is created and try again.' };
    }
    return { success: false, error: error.message };
  }
}

async function getUserStoreInfo(userId) {
  try {
    const snap = await withTimeout(
      firebase.firestore().collection('shops').where('ownerId', '==', userId).limit(1).get(),
      15000,
      'Loading store information timed out.'
    );
    if (snap.empty) return { success: false, error: 'Store info not found' };
    const doc = snap.docs[0];
    const data = doc.data();
    return {
      success: true,
      id: doc.id,
      data: {
        store_name: data.shopName,
        store_slug: data.slug,
        whatsapp_number: data.whatsappNumber || '',
        order_channel: data.orderChannel || 'whatsapp',
        telegram_chat_id: data.telegramChatId || '',
        description: data.description || '',
        logo: data.logo || '',
        created_at: data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : ''
      }
    };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

async function updateStoreInfo(userId, updates) {
  try {
    const shopInfo = await getUserStoreInfo(userId);
    if (!shopInfo.success) return shopInfo;

    const storeSlug = updates.store_slug ? normalizeStoreSlug(updates.store_slug) : shopInfo.data.store_slug;
    if (storeSlug !== shopInfo.id) {
      return { success: false, error: 'Store URL changes require support.' };
    }

    await firebase.firestore().collection('shops').doc(shopInfo.id).update({
      shopName: updates.store_name || shopInfo.data.store_name,
      slug: storeSlug,
      description: updates.description || shopInfo.data.description || '',
      logo: updates.logo || shopInfo.data.logo || '',
      whatsappNumber: updates.whatsapp_number || shopInfo.data.whatsapp_number || '',
      orderChannel: updates.order_channel || shopInfo.data.order_channel || 'whatsapp',
      telegramChatId: updates.telegram_chat_id || shopInfo.data.telegram_chat_id || '',
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

async function logout() {
  await firebase.auth().signOut();
  localStorage.removeItem(LEGACY_USER_KEY);
  localStorage.removeItem(LEGACY_USERS_KEY);
  window.location.href = 'index.html';
}

function withTimeout(promise, timeoutMs, timeoutMessage) {
  let timer;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
    })
  ]).finally(() => clearTimeout(timer));
}