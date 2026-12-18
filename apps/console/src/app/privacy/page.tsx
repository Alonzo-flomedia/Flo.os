export const metadata = { title: "Privacy policy · FLO.OS" };

export default function Privacy() {
  return (
    <main style={{ maxWidth: 760, margin: "40px auto", padding: "0 20px", lineHeight: 1.6 }}>
      <h1>FLO.OS privacy policy</h1>
      <p className="sub">Flo Media Marketing · last updated December 18, 2026</p>

      <h3>What FLO.OS is</h3>
      <p>FLO.OS is a marketing reporting console that Flo Media Marketing runs for its clients. Only people
        invited by Flo Media can sign in, and each person sees only the clients they belong to.</p>

      <h3>What we collect</h3>
      <ul>
        <li><b>Account details:</b> your email address, used to sign you in.</li>
        <li><b>Client business details</b> entered by Flo Media staff or the client: name, website, service area, goals and leads.</li>
        <li><b>Data from accounts you connect</b>, read-only: Google Search Console (search clicks, impressions, queries and pages)
          and Google Analytics (sessions, users and conversions), and other marketing accounts once they are connected.</li>
        <li><b>Public website pages</b> of the client's own website, read by our crawler.</li>
      </ul>

      <h3>How we use it</h3>
      <p>Only to show marketing reports and recommendations to the client and to Flo Media staff working for that client.
        We do not sell data, use it for advertising, or share it with anyone else, except the service providers that host
        FLO.OS (Vercel and Supabase) under their own security terms.</p>

      <h3>Google user data</h3>
      <p>FLO.OS's use and transfer of information received from Google APIs adheres to the{" "}
        <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>,
        including the Limited Use requirements. FLO.OS requests read-only access. It never changes anything in your Google
        accounts, does not let people read the data except as described above, and does not use Google user data to train
        general-purpose AI models.</p>

      <h3>Storage and security</h3>
      <p>Data is stored in a database with row-level access controls so each client's data is separated. Connection
        tokens are stored server-side and never shown in the browser.</p>

      <h3>Disconnecting and deleting</h3>
      <p>You can remove FLO.OS's access to a Google account at any time at{" "}
        <a href="https://myaccount.google.com/permissions">myaccount.google.com/permissions</a>. To have your data deleted,
        email <a href="mailto:alonzo@flomediamarketing.com">alonzo@flomediamarketing.com</a>; we delete it within 30 days.</p>

      <h3>Contact</h3>
      <p>Flo Media Marketing · <a href="mailto:alonzo@flomediamarketing.com">alonzo@flomediamarketing.com</a></p>
    </main>
  );
}
