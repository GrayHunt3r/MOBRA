import { defineConfig } from "vite";

export default defineConfig({
  // Relative asset paths: works under a GitHub Pages subpath (user.github.io/repo/)
  // as well as from a plain static server / extracted zip.
  base: "./",
  resolve: {
    alias: {
      "@core": new URL("./src/core", import.meta.url).pathname,
      "@data": new URL("./src/data", import.meta.url).pathname,
      "@render": new URL("./src/render", import.meta.url).pathname,
      "@ui": new URL("./src/ui", import.meta.url).pathname,
    },
  },
});
