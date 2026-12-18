import { isStandalone, signIn } from "../../../shared/services/auth";

/**
 * Shown when Stocked's server doesn't know who this is: the Cloudflare Access sign-in ran out, or this email
 * isn't one of the two on the list. Signing in happens on Cloudflare's page, then comes back here.
 */
export function SignIn({ error }: { error?: string | null }) {
  return (
    <main className="center-page signin">
      <img
        className="app-icon"
        src="/icon-192.png"
        width="112"
        height="112"
        alt=""
      />
      <h1 className="wordmark">Stocked</h1>
      <p className="muted">Keep the kitchen stocked, together.</p>
      <button className="btn primary big" onClick={signIn}>
        Sign in
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!isStandalone() && <InstallHint />}
    </main>
  );
}

function InstallHint() {
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  return (
    <p className="hint">
      {ios
        ? "Tip: install it first. Tap Share, then “Add to Home Screen”, then sign in from the new icon."
        : "Tip: install it from Chrome’s menu (⋮ → Install app) so it opens like a regular app."}
    </p>
  );
}
