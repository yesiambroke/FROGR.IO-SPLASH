/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Optional WebSocket endpoint (e.g. wss://sp.frogr.io/ws). Default: same origin /ws. */
  readonly VITE_WS_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
