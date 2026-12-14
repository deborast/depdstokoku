import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getDatabase } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

const firebaseConfig = {
  apiKey: "AIzaSyDMVj69hvkqwXxVi5_UJqApaDm1hkO6wr0",
  authDomain: "depdstokoku.firebaseapp.com",
  databaseURL: "https://depdstokoku-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "depdstokoku",
  storageBucket: "depdstokoku.firebasestorage.app",
  messagingSenderId: "357662936576",
  appId: "1:357662936576:web:983382425bbe75b79292e5"
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getDatabase(app);

export function getStorePath(uid, storeId, subPath = "") {
  const cleanSub = subPath ? `/${subPath.replace(/^\/+/, "")}` : "";
  return `users/${uid}/stores/${storeId}${cleanSub}`;
}