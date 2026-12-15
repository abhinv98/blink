import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"
import { viteSingleFile } from "vite-plugin-singlefile"

// Builds one self-contained HTML file that blinkd loads into its click-through overlay window.
export default defineConfig({ plugins: [react(), tailwindcss(), viteSingleFile()], build: { assetsInlineLimit: 1e9 } })
