import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5199,
    strictPort: true,
    host: true,
    proxy: { "/api": { target: "http://localhost:5200", changeOrigin: true } },
  },
  preview: {
    port: 5199,
    strictPort: true,
    host: true,
    proxy: { "/api": { target: "http://localhost:5200", changeOrigin: true } },
  },
});
