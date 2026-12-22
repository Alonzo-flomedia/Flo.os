"use client";
import { useActionState } from "react";
import { signIn } from "./actions";

export function LoginForm({ expired }: { expired: boolean }) {
  const [state, action, pending] = useActionState(signIn, undefined);
  return (
    <main className="login">
      <h1>FLO.OS</h1>
      <p className="sub">Flo Media marketing console</p>
      {state?.sent ? <p className="ok">{state.sent}</p> : (
        <form action={action}>
          {expired && !state && (
            <p className="err">That link expired or was already used. Enter your email and get a new sign-in link.</p>
          )}
          <input name="email" type="email" placeholder="Email" autoComplete="email" required />
          <input name="password" type="password" placeholder="Password" autoComplete="current-password" />
          <button name="mode" value="password" disabled={pending}>{pending ? "Signing in…" : "Sign in"}</button>
          <button name="mode" value="link" className="secondary" disabled={pending} formNoValidate>
            Email me a sign-in link
          </button>
          {state?.error && <p className="err">{state.error}</p>}
          <p className="fine">Invited by Flo Media? Enter your email and use the sign-in link.</p>
        </form>
      )}
    </main>
  );
}
