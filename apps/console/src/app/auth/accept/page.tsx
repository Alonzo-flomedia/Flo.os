"use client";
import { useEffect, useRef } from "react";
import { acceptSession } from "./actions";

// Invite links put the session after the "#", which only the browser can read.
export default function AcceptPage() {
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const p = new URLSearchParams(window.location.hash.slice(1));
    const access = p.get("access_token"), refresh = p.get("refresh_token");
    window.history.replaceState(null, "", window.location.pathname);
    if (!access || !refresh) { window.location.replace("/login?expired=1"); return; }
    acceptSession(access, refresh).catch(() => false)
      .then((ok) => window.location.replace(ok ? "/" : "/login?expired=1"));
  }, []);
  return (
    <main className="login">
      <h1>FLO.OS</h1>
      <p className="sub">Signing you in…</p>
    </main>
  );
}
