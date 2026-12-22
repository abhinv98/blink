import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import { viteSingleFile } from "vite-plugin-singlefile"

// A second, independent single-file page for Blink's standard desktop window.
export default defineConfig({
  base: "./",
  plugins: [react(), viteSingleFile()],
  build: {
    outDir: "dist/desktop",
    assetsInlineLimit: 1e9,
    rollupOptions: { input: "desktop.html" },
  },
})
