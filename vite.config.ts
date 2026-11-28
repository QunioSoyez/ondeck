import { defineConfig } from "vite";
import { cloudflare } from "@cloudflare/vite-plugin";

// The Cloudflare plugin builds the page and the Worker together,
// and runs the Worker in the real Workers runtime during `npm run dev`.
export default defineConfig({
  plugins: [cloudflare()],
});
