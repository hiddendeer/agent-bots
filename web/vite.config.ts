import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const backend = "http://127.0.0.1:" + (process.env.MCP_PORT || 8787);
export default defineConfig({
  root: "ui",
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      "/api": backend,
      "/legacy": backend,
      "/app.js": backend,
      "/app.css": backend,
    },
  },
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        entryFileNames: "workbench.js",
        assetFileNames: "workbench.[ext]",
      },
    },
  },
});
