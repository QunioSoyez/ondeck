import { defineConfig } from "vite";
import { cloudflare } from "@cloudflare/vite-plugin";

// The Cloudflare plugin builds the page and the Worker together,
// and runs the Worker in the real Workers runtime during `npm run dev`.
// Three pages: landing (/), the guide (/guide/), and About (/about/).
// The page list goes on the browser ("client") build only; a top-level `build`
// would also apply to the Worker build and break it.
export default defineConfig({
  plugins: [cloudflare()],
  environments: {
    client: {
      build: {
        rolldownOptions: {
          input: {
            main: "index.html",
            guide: "guide/index.html",
            about: "about/index.html",
          },
        },
      },
    },
  },
});
