/**
 * Central API URL configuration for:
 * 1. Vite development mode (uses relative "" so Vite dev proxy handles /api -> backend)
 * 2. Browser production build (uses VITE_API_BASE_URL or http://127.0.0.1:8000)
 * 3. Packaged Electron desktop mode (uses window.__KONE_API_BASE__, VITE_API_BASE_URL, or http://127.0.0.1:8000)
 */

const runtimeElectronBase =
  typeof window !== "undefined" && (window as unknown as { __KONE_API_BASE__?: string }).__KONE_API_BASE__
    ? (window as unknown as { __KONE_API_BASE__?: string }).__KONE_API_BASE__?.trim()
    : undefined;

const envBase = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim();

export const API_BASE_URL: string = (() => {
  if (runtimeElectronBase) {
    return runtimeElectronBase.replace(/\/+$/, "");
  }
  if (envBase) {
    return envBase.replace(/\/+$/, "");
  }
  if (import.meta.env.DEV) {
    return "";
  }
  return "http://127.0.0.1:8000";
})();

export function resolveApiUrl(pathOrUrl: string): string {
  if (!pathOrUrl) {
    return "";
  }
  if (/^https?:\/\//i.test(pathOrUrl)) {
    return pathOrUrl;
  }
  const normalizedPath = pathOrUrl.startsWith("/") ? pathOrUrl : `/${pathOrUrl}`;
  return `${API_BASE_URL}${normalizedPath}`;
}
