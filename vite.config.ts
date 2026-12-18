/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { VitePWA } from "vite-plugin-pwa";

import pkg from "./package.json" with { type: "json" };

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    // Shown in Settings so you can tell which deploy a phone is running.
    __BUILD_ID__: JSON.stringify(
      new Date().toISOString().slice(0, 16).replace("T", " "),
    ),
  },
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      // We register the service worker ourselves (src/pwa.ts) and ask before reloading.
      registerType: "prompt",
      injectRegister: false,
      includeAssets: ["favicon.svg", "apple-touch-icon.png", "badge-96.png"],
      manifest: {
        name: "Stocked",
        short_name: "Stocked",
        description: "Our shared grocery list",
        theme_color: "#15111e",
        background_color: "#15111e",
        display: "standalone",
        orientation: "portrait",
        start_url: "/",
        // Links into the installed app load in the open window instead of only focusing it.
        launch_handler: { client_mode: "navigate-existing" },
        scope: "/",
        icons: [
          { src: "icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png" },
          {
            src: "icon-maskable-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      workbox: {
        // Push and notification-click handlers live in public/push-sw.js.
        importScripts: ["push-sw.js"],
        globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
        // The API and Cloudflare Access's sign-in pages must always come from the network, never the app shell.
        navigateFallbackDenylist: [/^\/api\//, /^\/cdn-cgi\//],
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/fonts\.(googleapis|gstatic)\.com\/.*/i,
            handler: "CacheFirst",
            options: {
              cacheName: "google-fonts",
              expiration: { maxEntries: 20, maxAgeSeconds: 60 * 60 * 24 * 365 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
    }),
  ],
  build: { chunkSizeWarningLimit: 1200 },
  // `npm run dev` talks to `wrangler dev` (cd worker && npx wrangler@4 dev) for /api, live socket included.
  server: { proxy: { "/api": { target: "http://127.0.0.1:8787", ws: true } } },
  test: {
    include: ["src/**/*.test.ts", "worker/**/*.test.ts"],
  },
});
