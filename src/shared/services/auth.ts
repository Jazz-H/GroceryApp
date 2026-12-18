// Signing in is Cloudflare Access's job (docs/adr/0001-cloudflare-stack.md): it stands in front of the whole app,
// so by the time Stocked loads, the person has signed in with Google or an emailed code.
/** True when running from the home screen (installed PWA) rather than a browser tab. */
export function isStandalone(): boolean {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/** iPhone or iPad (iPadOS reports itself as a Mac, so check for touch too). */
export function isIOS(): boolean {
  return (
    /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1)
  );
}

/** Opens Cloudflare's sign-in. /api/signin isn't cached by the app, so Access always sees the request, and the
 *  server sends it back to the app once signed in. */
export function signIn() {
  location.assign("/api/signin");
}

/** Signs out of Cloudflare Access on this device. */
export function signOut(): Promise<void> {
  localStorage.removeItem("stocked-me");
  location.assign("/cdn-cgi/access/logout");
  return new Promise(() => {});
}
