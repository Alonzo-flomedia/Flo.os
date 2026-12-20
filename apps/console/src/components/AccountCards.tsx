// Placeholder cards for accounts that still need developer access or secure key storage.
// They show what each connection will do; none of them reads or writes anything yet.

type Card = { name: string; what: string; needs: string };

export const PAID_MEDIA: Card[] = [
  { name: "Google Ads", what: "Spend, clicks, conversions and cost per lead by campaign.", needs: "Google Ads developer token (applied for by Flo Media)." },
  { name: "Meta Business Suite", what: "Facebook and Instagram ad spend, leads and cost per lead.", needs: "Meta app review for ads read access." },
  { name: "Microsoft Ads", what: "Bing ad spend, clicks and conversions.", needs: "Microsoft Advertising developer token and Azure app." },
];

export const OTHER: Card[] = [
  { name: "CallRail", what: "Every tracked call, matched to the ad or page that drove it.", needs: "CallRail API key, stored encrypted." },
  { name: "Google Business Profile", what: "Calls, direction requests, website clicks and reviews from Maps.", needs: "Google Business Profile API access request." },
  { name: "Rhino Ranks", what: "Links built for the client, tracked against search results.", needs: "Order reports (no public API), imported on a schedule." },
];

function One({ c }: { c: Card }) {
  return (
    <div className="level">
      <b>{c.name}</b> <span className="pill pending">Setting up</span>
      <p className="fine">{c.what}</p>
      <p className="fine"><i>Needs: {c.needs}</i></p>
    </div>
  );
}

export function AccountCards({ title, cards, note }: { title: string; cards: Card[]; note?: string }) {
  return (
    <section className="card">
      <h3>{title}</h3>
      {note && <p className="fine">{note}</p>}
      {cards.map((c) => <One key={c.name} c={c} />)}
    </section>
  );
}

