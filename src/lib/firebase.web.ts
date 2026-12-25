
import { initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';

const firebaseConfig = {
  apiKey: "AIzaSyCS47qA5Fhjlqm2rhdCq_qVLCIsqlyHntA",
  authDomain: "lifenest-dcb75.firebaseapp.com",
  projectId: "lifenest-dcb75",
  storageBucket: "lifenest-dcb75.firebasestorage.app",
  messagingSenderId: "313969528177",
  appId: "1:313969528177:web:b157a9de1aff35f767bad0"
};

const app = initializeApp(firebaseConfig);

export const auth = getAuth(app);
export const db = getFirestore(app);
