/// <reference types="vite/client" />

/**
 * The environment variables this app reads, typed. Declaring them here keeps
 * `import.meta.env` from widening to `any` at every call site.
 */
interface ImportMetaEnv {
  /**
   * Absolute origin of the API, e.g. `https://aperture.example`. Unset means
   * same-origin, which is how the built app is served (the server hosts
   * `web/dist` and the API on one origin).
   */
  readonly VITE_API_URL?: string;
  /** JSON array of STUN/TURN servers, when the deployment needs them. */
  readonly VITE_ICE_SERVERS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
