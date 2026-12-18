import { CabinetPanel } from "@/components/cabinet-home-kit";
import type { User } from "@shared/schema";

function accountFields(user?: User | null) {
  return [
    ["Wallet address", user?.walletAddress || "Not connected"],
    ["Email", user?.email || "Not provided"],
    ["Name", [user?.firstName, user?.lastName].filter(Boolean).join(" ") || "Not provided"],
  ];
}

export function AccountDetails({ user }: { user?: User | null }) {
  return <CabinetPanel id="account" num="01" icon="wallet" title="Account information" description="Your wallet connection details">
    <dl className="ch-kv">{accountFields(user).map(([field, value]) => <div key={field}>
      <dt className="ch-k">{field}</dt><dd className={field === "Wallet address" ? "ch-mono" : undefined}>{value}</dd>
    </div>)}</dl>
  </CabinetPanel>;
}
