export type AppEnvironment = 'development' | 'preview' | 'production';

const rawEnv = (import.meta.env?.VITE_APP_ENV as string | undefined)?.toLowerCase();
const rawEnableDevStudio = String(import.meta.env?.VITE_ENABLE_DEV_STUDIO ?? '').toLowerCase();
const isViteDev = Boolean(import.meta.env?.DEV);

export const APP_ENV: AppEnvironment =
  rawEnv === 'production' || rawEnv === 'preview' || rawEnv === 'development'
    ? rawEnv
    : isViteDev
    ? 'development'
    : 'production';

/**
 * Strictly gate all write/editing/GitHub Studio tools behind VITE_ENABLE_DEV_STUDIO=true.
 * In local Vite development (`npm run dev`), also enabled unless explicitly set to 'false'.
 * In production builds, ALWAYS false unless explicitly enabled on a Preview/Dev deployment.
 */
export const IS_DEV_STUDIO_ENABLED: boolean =
  rawEnableDevStudio === 'true'
    ? true
    : rawEnableDevStudio === 'false'
    ? false
    : isViteDev && APP_ENV !== 'production';

export const SHOW_DEV_BUILD_BADGE: boolean =
  APP_ENV !== 'production' || IS_DEV_STUDIO_ENABLED;

export const GIT_BRANCH: string =
  (import.meta.env?.VITE_VERCEL_GIT_COMMIT_REF as string | undefined) ||
  (APP_ENV === 'development' ? 'dev-local' : APP_ENV);

export const GIT_COMMIT_SHA: string =
  ((import.meta.env?.VITE_VERCEL_GIT_COMMIT_SHA as string | undefined) || '').slice(0, 7);
