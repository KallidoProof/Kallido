

export interface FleetMember {
  wallet_address: string;
  record_method: "owner_wallet" | "signature" | "api_key";
  added_at: string | null;
}

export interface Fleet {
  id: string;
  name: string;
  slug: string;
  created_at: string | null;
  members: FleetMember[];
}

export function truncateWallet(addr: string) {
  return `${addr.slice(0, 10)}…${addr.slice(-6)}`;
}

export function ownershipMessage(slug: string, wallet: string) {
  return `kallido-fleet-member:${slug}:${wallet}`;
}

export const SLUG_REGEX = /^[a-z0-9][a-z0-9-]{1,58}[a-z0-9]$/;
