const KEY = "verre:session";
let memory: string | null = null;

export function takeLocalToken(): string | null {
  const match = /^#token=([^&]+)/.exec(location.hash);
  if (!match) return null;
  history.replaceState(null, "", `${location.pathname}${location.search}`);
  return match[1] ?? null;
}

export function getSession(): string | null {
  return readSession("sessionStorage", KEY) ?? memory;
}

function readSession(storage: "sessionStorage" | "localStorage", key: string) {
  try {
    return window[storage].getItem(key);
  } catch {
    return null;
  }
}

export function setSession(session: string) {
  memory = session;
  try {
    sessionStorage.setItem(KEY, session);
  } catch {
    // The in-memory session still works with storage disabled.
  }
}

export function clearSession(session: string | null) {
  if (!session) return;
  if (memory === session) memory = null;
  removeMatchingSession("sessionStorage", KEY, session);
}

function removeMatchingSession(storage: "sessionStorage" | "localStorage", key: string, session: string) {
  try {
    if (window[storage].getItem(key) === session) window[storage].removeItem(key);
  } catch {
    // The browser can block storage access.
  }
}
