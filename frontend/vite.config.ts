import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const uiBuild = process.env.VITE_UI_BUILD ?? "";
const appVersion = process.env.VITE_APP_VERSION ?? "1.1.0";

export default defineConfig({
  define: {
    __SENTIENT_UI_BUILD__: JSON.stringify(uiBuild),
    __SENTIENT_APP_VERSION__: JSON.stringify(appVersion),
  },
  plugins: [react()],
  server: {
    host: "0.0.0.0",
    port: 5174,
    // Avoid stale index.html / HMR edge cases in local dev (some clients cache aggressively).
    headers: { "Cache-Control": "no-store" },
    proxy: {
      "/api": {
        target: process.env.SENTIENT_API_URL || "http://api:8000",
        changeOrigin: true,
      },
    },
  },
});
