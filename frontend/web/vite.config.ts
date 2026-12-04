import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/v3": "http://127.0.0.1:18080",
      "/internal": "http://127.0.0.1:18080",
    },
  },
});
