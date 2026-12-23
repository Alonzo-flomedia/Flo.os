"use client";

/** Shown instead of a blank crash page. The usual cause is a tab opened before a deploy: its click
 * can still reach the server (an invite was sent this way), then the old page can't draw the new
 * version's reply. So never claim the click failed; ask the person to check first. */
export default function ErrorPage({ error }: { error: Error & { digest?: string } }) {
  const outdated = /server action|reading 'call'|loading (css )?chunk/i.test(`${error.name} ${error.message}`);
  return (
    <main className="login">
      <h1>{outdated ? "FLO.OS was just updated" : "Something went wrong"}</h1>
      <p className="sub">
        {outdated && "This page was open from before the update. "}
        Your last click may have gone through. Reload, then check before doing it again.
      </p>
      <button onClick={() => window.location.reload()}>Reload</button>
    </main>
  );
}
