import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
    // Inject the public (non-secret) Supabase credentials so tests that
    // mock Supabase operations can spy on the proxy-wrapped client without
    // hitting the "not configured" guard. These are the publishable anon
    // keys—safe to include here as they are already in .env.example.
    env: {
      VITE_SUPABASE_URL: "https://tkmnbedbxhvlsgvkzclz.supabase.co",
      VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_3UYFIkvWW2BjMVQKoxqH5g_PwXQGfQY",
    },
  },
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
});
