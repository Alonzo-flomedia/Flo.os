"use client";
import { useActionState } from "react";
import { signIn } from "./actions";

export default function LoginPage() {
  const [state, action, pending] = useActionState(signIn, undefined);
  return (
    <main className="login">
      <h1>FLO.OS</h1>
      <p className="sub">Flo Media marketing console</p>
      <form action={action}>
        <input name="email" type="email" placeholder="Email" autoComplete="email" required />
        <input name="password" type="password" placeholder="Password" autoComplete="current-password" required />
        <button disabled={pending}>{pending ? "Signing in…" : "Sign in"}</button>
        {state?.error && <p className="err">{state.error}</p>}
      </form>
    </main>
  );
}
