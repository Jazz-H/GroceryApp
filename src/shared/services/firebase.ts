// Since the move to Cloudflare (docs/adr/0001-cloudflare-stack.md), Firebase does one job: it reaches Gemini
// through AI Logic's free tier to read receipt photos and recipes. Sign-in is Cloudflare Access and the data is
// Stocked's own sync (./db). The Firebase app has no sign-in and no database; it only carries the web config.
import { initializeApp } from "firebase/app";

const env = import.meta.env;
/** Local dev without Cloudflare (VITE_USE_EMULATORS): sample answers instead of Gemini. */
export const usingEmulators = env.VITE_USE_EMULATORS === "true";

const config = {
  apiKey: env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: env.VITE_FIREBASE_PROJECT_ID,
  appId: env.VITE_FIREBASE_APP_ID,
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID,
};

/** False until the Firebase web config is in the build; receipt and recipe reading say so. */
export const aiConfigured = Boolean(config.apiKey && config.projectId);

export const app = initializeApp(
  aiConfigured ? config : { apiKey: "missing", projectId: "missing" },
);

export { db } from "./db";
