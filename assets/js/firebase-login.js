import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import {
  initializeAuth, inMemoryPersistence, browserPopupRedirectResolver, GoogleAuthProvider,
  signInWithPopup, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  sendEmailVerification, sendPasswordResetEmail, signOut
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
export async function login(method, email, password) {
  try {
    if (method === 'reset') {
      await sendPasswordResetEmail(auth,email);
      return {message:'Check your inbox for a Firebase password reset link.'};
    }
    const result = await (method === 'google' ? signInWithPopup(auth,new GoogleAuthProvider())
      : method === 'create' ? createUserWithEmailAndPassword(auth,email,password)
      : signInWithEmailAndPassword(auth,email,password));
    if (!result.user.emailVerified) {
      await sendEmailVerification(result.user);
      return {message:'Verify your Firebase email using the link in your inbox, then sign in again.'};
    }
    return {idToken:await result.user.getIdToken()};
  } finally { await signOut(auth); }
}
