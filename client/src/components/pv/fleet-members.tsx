import { requestErrorMessage } from "@/lib/api-error";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { Trash2, UserPlus, Loader2, X, Pencil, Check } from "lucide-react";
import { Input } from "@/components/ui/input";
import { AgentMark } from "@/components/pv/agent-mark";
import { formatDistanceToNow } from "date-fns";
import { AddMemberForm } from "@/components/pv/fleet-member-form";
import { type FleetMember, type Fleet, truncateWallet } from "@/components/pv/fleet-membership";

interface FleetCardProps {
  fleet: Fleet;
  sessionWallet: string;
  onDeleteRequest: (slug: string) => void;
}

const RECORD_METHOD_LABEL: Record<FleetMember["record_method"], string> = {
  owner_wallet: "owner wallet",
  signature: "signature",
  api_key: "api key",
};

export function FleetCard({ fleet, sessionWallet, onDeleteRequest }: FleetCardProps) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [addingMember, setAddingMember] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState(fleet.name);

  const renameMutation = useMutation({
    mutationFn: async (name: string) => {
      const res = await apiRequest("PATCH", `/v1/fleets/${fleet.slug}`, { name });
      return res.json();
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["/v1/fleets"] });
      toast({ title: "Fleet renamed", description: `Fleet is now called "${data.fleet.name}".` });
      setRenaming(false);
    },
    onError: (err: Error) => {
      const msg = requestErrorMessage(err, "Request failed.");
      toast({ title: "Failed to rename fleet", description: msg, variant: "destructive" });
    },
  });

  function toggleRename(open: boolean) {
    setDraftName(fleet.name);
    setRenaming(open);
  }

  function submitRename() {
    const trimmed = draftName.trim();
    if (trimmed.length < 2) {
      toast({ title: "Name too short", description: "Use at least two characters for the fleet name.", variant: "destructive" });
      return;
    }
    renameMutation.mutate(trimmed);
  }

  const removeMutation = useMutation({
    mutationFn: async (walletAddress: string) => {
      await apiRequest("DELETE", `/v1/fleets/${fleet.slug}/members/${encodeURIComponent(walletAddress)}`);
    },
    onSuccess: (_, walletAddress) => {
      qc.invalidateQueries({ queryKey: ["/v1/fleets"] });
      toast({ title: "Member removed", description: `${truncateWallet(walletAddress)} removed from ${fleet.name}.` });
    },
    onError: (err: Error) => {
      toast({ title: "Failed to remove member", description: requestErrorMessage(err, "Request failed."), variant: "destructive" });
    },
  });

  return (
    <article className="fl-fcard">
      <div className="fl-fcard__head">
        <div className="min-w-0 flex-1">
          {renaming ? (
            <div className="fl-rename">
              <Input
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") submitRename();
                  if (e.key === "Escape") toggleRename(false);
                }}
                autoFocus
                aria-label="Fleet name"
                disabled={renameMutation.isPending}
              />
              <button
                type="button"
                className="fl-icon-btn"
                onClick={submitRename}
                disabled={renameMutation.isPending}
                title="Save name"
                aria-label="Save name"
              >
                {renameMutation.isPending ? <Loader2 className="animate-spin" /> : <Check />}
              </button>
              <button
                type="button"
                className="fl-icon-btn"
                onClick={() => toggleRename(false)}
                disabled={renameMutation.isPending}
                title="Cancel"
                aria-label="Cancel"
              >
                <X />
              </button>
            </div>
          ) : (
            <div className="fl-fcard__name">
              <h2 className="fl-fcard__t">{fleet.name}</h2>
              <button
                type="button"
                className="fl-icon-btn fl-icon-btn--sm fl-icon-btn--ghost"
                onClick={() => toggleRename(true)}
                title="Rename fleet"
                aria-label="Rename fleet"
              >
                <Pencil />
              </button>
            </div>
          )}
          <div className="fl-fcard__meta">
            <span className="pv-tag pv-tag--q"><span className="zo-t">slug: {fleet.slug}</span></span>
            {fleet.created_at && (
              <span className="fl-mono-s">created {formatDistanceToNow(new Date(fleet.created_at), { addSuffix: true })}</span>
            )}
            <span className="fl-mono-s">{fleet.members.length} {fleet.members.length === 1 ? "member" : "members"}</span>
          </div>
        </div>
        <div className="fl-fcard__actions">
          <Link href={`/fleet?fleet=${fleet.slug}`} className="pv-btn pv-btn--line pv-btn--sm">
            <span className="zo-t">View alignment</span><span className="pv-arr">→</span>
          </Link>
          <button
            type="button"
            className="fl-icon-btn fl-icon-btn--danger"
            onClick={() => onDeleteRequest(fleet.slug)}
            title="Delete fleet"
            aria-label="Delete fleet"
          >
            <Trash2 />
          </button>
        </div>
      </div>

      <div className="fl-fcard__body">
        {fleet.members.length === 0 ? (
          <p className="fl-empty-line">Add a member to this empty fleet.</p>
        ) : (
          <div className="fl-members fl-table-wrap">
            <table className="pv-table">
              <thead>
                <tr>
                  <th>Wallet</th>
                  <th className="hidden sm:table-cell">Ownership check</th>
                  <th className="hidden md:table-cell">Added</th>
                  <th><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {fleet.members.map((m) => (
                  <tr key={m.wallet_address}>
                    <td>
                      <span className="fl-agent">
                        <AgentMark wallet={m.wallet_address} size={22} />
                        <span className="font-mono">{truncateWallet(m.wallet_address)}</span>
                      </span>
                    </td>
                    <td className="hidden sm:table-cell">
                      <span className={`pv-tag ${m.record_method === "owner_wallet" ? "pv-tag--accent" : "pv-tag--q"}`}>
                        <span className="zo-t">{RECORD_METHOD_LABEL[m.record_method] ?? m.record_method.replace("_", " ")}</span>
                      </span>
                    </td>
                    <td className="hidden fl-muted md:table-cell">
                      {m.added_at
                        ? formatDistanceToNow(new Date(m.added_at), { addSuffix: true })
                        : "—"}
                    </td>
                    <td className="fl-r">
                      <button
                        type="button"
                        className="fl-icon-btn fl-icon-btn--sm fl-icon-btn--danger"
                        onClick={() => removeMutation.mutate(m.wallet_address)}
                        disabled={removeMutation.isPending}
                        title="Remove member"
                        aria-label={`Remove ${truncateWallet(m.wallet_address)}`}
                      >
                        <X />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {addingMember ? (
          <AddMemberForm
            fleet={fleet}
            sessionWallet={sessionWallet}
            onClose={() => setAddingMember(false)}
          />
        ) : (
          <button
            type="button"
            className="pv-btn pv-btn--ghost pv-btn--sm fl-self-start"
            onClick={() => setAddingMember(true)}
          >
            <UserPlus />
            <span className="zo-t">Add member</span>
          </button>
        )}
      </div>
    </article>
  );
}
