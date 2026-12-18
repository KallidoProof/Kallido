import { useCopy } from "@/hooks/use-copy";
import { requestErrorMessage } from "@/lib/api-error";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { UserPlus, Loader2, ShieldCheck, Copy, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { StatusIndicator } from "@/components/status-indicator";
import { Label } from "@/components/ui/label";
import { type Fleet, truncateWallet, ownershipMessage } from "@/components/pv/fleet-membership";

interface AddMemberFormProps {
  fleet: Fleet;
  sessionWallet: string;
  onClose: () => void;
}

export function AddMemberForm({ fleet, sessionWallet, onClose }: AddMemberFormProps) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [wallet, setWallet] = useState("");
  const [recordType, setRecordType] = useState<"signature" | "api_key">("signature");
  const [signature, setSignature] = useState("");
  const [apiKey, setApiKey] = useState("");
  const { copy, copied } = useCopy();

  const trimmedWallet = wallet.trim();
  const isOwnWallet = trimmedWallet === sessionWallet;
  const msgToSign = trimmedWallet ? ownershipMessage(fleet.slug, trimmedWallet) : "";

  const copyMsg = () => { if (msgToSign) void copy(msgToSign); };

  const addMutation = useMutation({
    mutationFn: async () => {
      const body: Record<string, string> = { wallet_address: trimmedWallet };
      if (!isOwnWallet) {
        if (recordType === "signature") body.signature = signature.trim();
        else body.api_key = apiKey.trim();
      }
      const res = await apiRequest("POST", `/v1/fleets/${fleet.slug}/members`, body);
      return res.json();
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["/v1/fleets"] });
      toast({
        title: data.already_member ? "Already a member" : "Member added",
        description: data.already_member
          ? `${truncateWallet(trimmedWallet)} was already in the fleet.`
          : `${truncateWallet(trimmedWallet)} added to ${fleet.name}.`,
      });
      onClose();
    },
    onError: (err: Error) => {
      const msg = requestErrorMessage(err, "Request failed.");
      toast({ title: "Failed to add member", description: msg, variant: "destructive" });
    },
  });

  const canSubmit = trimmedWallet.length > 0 && (
    isOwnWallet ||
    (recordType === "signature" && signature.trim().length > 0) ||
    (recordType === "api_key" && apiKey.trim().length > 0)
  );

  return (
    <div className="fl-add">
      <div className="fl-add__head">
        <p className="fl-add__t">Add a member wallet</p>
        <button type="button" className="fl-icon-btn fl-icon-btn--sm" onClick={onClose} aria-label="Close">
          <X />
        </button>
      </div>

      <div className="fl-field">
        <Label htmlFor={`wallet-${fleet.id}`}>Member wallet address</Label>
        <Input
          id={`wallet-${fleet.id}`}
          placeholder="Solana address, e.g. 7xKX…sgAsU"
          value={wallet}
          onChange={(e) => setWallet(e.target.value)}
          className="font-mono text-sm"
        />
      </div>

      {trimmedWallet && (
        isOwnWallet ? (
          <StatusIndicator status="verified" as="p" className="flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
            You already signed in with this wallet.
          </StatusIndicator>
        ) : (
          <div className="fl-field">
            <div className="fl-seg fl-seg--fit" role="group" aria-label="Wallet ownership">
              <button
                type="button"
                className={`fl-seg__b${recordType === "signature" ? " is-on" : ""}`}
                aria-pressed={recordType === "signature"}
                onClick={() => setRecordType("signature")}
                data-testid={`button-record-sig-${fleet.slug}`}
              >
                <span className="zo-t">Wallet signature</span>
              </button>
              <button
                type="button"
                className={`fl-seg__b${recordType === "api_key" ? " is-on" : ""}`}
                aria-pressed={recordType === "api_key"}
                onClick={() => setRecordType("api_key")}
                data-testid={`button-record-key-${fleet.slug}`}
              >
                <span className="zo-t">API key</span>
              </button>
            </div>

            {recordType === "signature" ? (
              <div className="fl-field">
                <p className="fl-field__hint">
                  Sign this message with the member wallet (Phantom, Solflare or Backpack: “Sign message”). Paste the base58 signature below.
                </p>
                <div className="fl-msg">
                  <code className="font-mono text-xs break-all select-all">
                    {msgToSign}
                  </code>
                  <button
                    type="button"
                    className="fl-icon-btn fl-icon-btn--sm"
                    onClick={copyMsg}
                    title="Copy message to sign"
                    aria-label="Copy message to sign"
                  >
                    <Copy />
                  </button>
                </div>
                {copied && <StatusIndicator status="verified" as="p">Copied!</StatusIndicator>}
                <Input
                  placeholder="Base58 signature, 87–88 characters"
                  value={signature}
                  onChange={(e) => setSignature(e.target.value)}
                  className="font-mono text-xs"
                  aria-label="Signature"
                />
              </div>
            ) : (
              <div className="fl-field">
                <p className="fl-field__hint">
                  Provide an active API key (<code>kd_…</code>) issued to the owner of the member wallet.
                </p>
                <Input
                  type="password"
                  placeholder="kd_…"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  className="font-mono text-xs"
                  aria-label="API key"
                />
              </div>
            )}
          </div>
        )
      )}

      <button
        type="button"
        className="pv-btn pv-btn--accent pv-btn--sm fl-self-start"
        disabled={!canSubmit || addMutation.isPending}
        onClick={() => addMutation.mutate()}
      >
        {addMutation.isPending ? <Loader2 className="animate-spin" /> : <UserPlus />}
        <span className="zo-t">Add member</span>
      </button>
    </div>
  );
}
