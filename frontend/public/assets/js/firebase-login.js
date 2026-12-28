import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import {
  initializeAuth, inMemoryPersistence, browserPopupRedirectResolver, GoogleAuthProvider,
  signInWithPopup, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  sendPasswordResetEmail, signOut
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';

const app = initializeApp({
  apiKey: 'AIzaSyCkuXWH5VPTXpiCoZIv9f2RaDFanE35c1I',
  authDomain: 'madman-ai-technologies.firebaseapp.com',
  projectId: 'madman-ai-technologies',
  storageBucket: 'madman-ai-technologies.firebasestorage.app',
  messagingSenderId: '201359670737',
  appId: '1:201359670737:web:1e6a41b2f36f8a704eb4f0',
  measurementId: 'G-BM2RNWEH6Q'
});
const auth = initializeAuth(app, { persistence: inMemoryPersistence, popupRedirectResolver: browserPopupRedirectResolver });
async function tokenFor(operation) {
  try {
    const credential = await operation();
    return await credential.user.getIdToken(true);
  } finally {
    await signOut(auth);
  }
}

export function signIn(email, password) {
  return tokenFor(() => signInWithEmailAndPassword(auth, email, password));
}

export function signInGoogle() {
  const provider = new GoogleAuthProvider();
  return tokenFor(() => signInWithPopup(auth, provider));
}

export function signUp(email, password) {
  return tokenFor(async () => {
    try {
      return await createUserWithEmailAndPassword(auth, email, password);
    } catch (error) {
      // A previous registration may have created the Firebase account before
      // the portal profile was saved. Verify the password before retrying.
      if (error.code !== 'auth/email-already-in-use') throw error;
      return signInWithEmailAndPassword(auth, email, password);
    }
  });
}

export function resetPassword(email) {
  return sendPasswordResetEmail(auth, email);
}
