import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { socketUrlProblem } from './src/socketUrl.js'

// Vite reads .env files from the project root, which is not always the cwd.
const envDir = fileURLToPath(new URL('.', import.meta.url))

// https://vitejs.dev/config/
export default defineConfig(({ command, mode }) => {
  // Keyed on the command, not the mode: every `vite build` emits a production
  // bundle whatever its --mode, while `vite preview` only serves one.
  if (command === 'build') {
    // A missing or plaintext signaling URL fails the build here, not in users' lobbies.
    const env = loadEnv(mode, envDir, 'VITE_')
    const problem = socketUrlProblem(env.VITE_SOCKET_URL, { production: true })
    if (problem) throw new Error(`Refusing to build: ${problem}`)
  }
  return {
    plugins: [react()],
    // onnxruntime's import.meta.url shim reads `document`, which an IIFE worker lacks.
    worker: { format: 'es' },
  }
})
