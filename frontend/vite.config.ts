import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const BACKEND_TARGET = "http://127.0.0.1:8000";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/auth": BACKEND_TARGET,
      "/voice": { target: BACKEND_TARGET, ws: true },
      "/telephony": { target: BACKEND_TARGET, ws: true },
      "/knowledge": BACKEND_TARGET,
      "/appointments": BACKEND_TARGET,
      "/doctors": BACKEND_TARGET,
      "/tickets": BACKEND_TARGET,
      "/health": BACKEND_TARGET,
    },
  },
});
