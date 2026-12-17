"use client";
import { useRouter } from "next/navigation";

export function ClientSwitcher({ clients, current }: {
  clients: { slug: string; name: string }[];
  current: string;
}) {
  const router = useRouter();
  return (
    <label>
      <span className="sub" style={{ display: "block", margin: "0 0 4px" }}>Client</span>
      <select
        value={current}
        onChange={(e) => router.push(`/c/${e.target.value}`)}
        style={{ width: "100%" }}
        aria-label="Switch client"
      >
        {clients.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}
      </select>
    </label>
  );
}
