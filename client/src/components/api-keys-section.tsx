import { useCopy } from "@/hooks/use-copy";
import { requestErrorMessage } from "@/lib/api-error";
import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { PvIcon } from "@/components/pv/icons";
import { CabinetPanel } from "@/components/cabinet-home-kit";
import { format } from "date-fns";

type ApiKey = Record<"id" | "prefix" | "name", string> & {
  requestCount: number;
  lastUsedAt: string | null;
  isActive: boolean;
  createdAt: string;
}

type KeyRevealState = {
  key: string;
  title: string;
  description: string;
  warningText?: string;
};

function KeyRevealDialog({ state, onClose }: { state: KeyRevealState; onClose(): void }) {
  const { toast } = useToast();
  const { copy, copied } = useCopy();

  const handleCopy = async () => {
    const ok = await copy(state.key);
    toast(ok ? { title: "Copied!", description: "API key copied to clipboard." }
      : { title: "Copy failed", description: "Please copy the key manually.", variant: "destructive" });
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-md ch-dialog">
        <DialogHeader>
          <DialogTitle>{state.title}</DialogTitle>
          <DialogDescription>{state.description}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="ch-secret">
            <code>{state.key}</code>
            <button
              type="button"
              className="pv-sq"
              onClick={handleCopy}
              aria-label="Copy API key"
            >
              <PvIcon name={copied ? "check" : "copy"} />
            </button>
          </div>

          <div className="ch-warn">
            <PvIcon name="incident" />
            <p>{state.warningText || "Save a copy before closing. The full key is available only here."}</p>
          </div>
        </div>

        <DialogFooter>
          <button type="button" className="pv-btn pv-btn--accent" onClick={onClose}>
            <span className="zo-t">I've saved my key</span>
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ApiKeysSection() {
  const { toast } = useToast();

  const [createOpen, setCreateOpen] = useState(false);
  const [newKeyName, setNewKeyName] = useState("");
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [keyReveal, setKeyReveal] = useState<KeyRevealState | null>(null);

  const { data, isLoading } = useQuery<{ keys: ApiKey[] }>({
    queryKey: ["/v1/keys"],
  });

  const keys = data?.keys ?? [];

  const createMutation = useMutation({
    mutationFn: async (name: string) => {
      const res = await apiRequest("POST", "/v1/keys", { name });
      return res.json();
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/v1/keys"] });
      setCreateOpen(false);
      setNewKeyName("");
      setKeyReveal({
        key: data.key,
        title: "API key created",
        description: `Your new API key "${data.name}" is ready. Save a copy before leaving this dialog.`,
      });
    },
    onError: (err: Error) => {
      toast({
        title: "Failed to create key",
        description: requestErrorMessage(err, "Request failed."),
        variant: "destructive",
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (keyId: string) => {
      const res = await apiRequest("DELETE", `/v1/keys/${keyId}`);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/v1/keys"] });
      setDeleteTargetId(null);
      toast({ title: "Key deleted", description: "Key deleted. Requests using it will no longer authenticate." });
    },
    onError: (err: Error) => {
      toast({ title: "Failed to delete key", description: requestErrorMessage(err, "Request failed."), variant: "destructive" });
    },
  });

  const rotateMutation = useMutation({
    mutationFn: async (keyId: string) => {
      const res = await apiRequest("POST", `/v1/keys/${keyId}/rotate`);
      return res.json();
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/v1/keys"] });
      setKeyReveal({
        key: data.key,
        title: "API key rotated",
        description: "Update your agents with the replacement key. The previous key expires in 24 hours.",
        warningText: "Save the replacement now. The previous key works for another 24 hours.",
      });
    },
    onError: (err: Error) => {
      toast({ title: "Failed to rotate key", description: requestErrorMessage(err, "Request failed."), variant: "destructive" });
    },
  });

  const handleCreate = () => {
    const name = newKeyName.trim();
    if (!name) return;
    createMutation.mutate(name);
  };

  const deleteTarget = keys.find((k) => k.id === deleteTargetId);

  return (
    <CabinetPanel
      num="02"
      icon="key"
      title="API Keys"
      description={<>Authenticate an agent by sending <code className="ch-code">Authorization: Bearer kd_...</code></>}
      action={
        <button type="button" className="pv-btn pv-btn--accent pv-btn--sm" onClick={() => setCreateOpen(true)}>
          <span className="zo-t">+ New key</span>
        </button>
      }
    >
      {isLoading ? (
        <div className="ch-keys">
          {[1, 2].map((i) => (
            <div key={i} className="ch-skeleton" />
          ))}
        </div>
      ) : keys.length === 0 ? (
        <div className="ch-empty ch-empty--sm">
          <span className="ch-empty__ic" aria-hidden="true"><PvIcon name="key" /></span>
          <h3 className="ch-empty__t">No API keys yet</h3>
          <p className="ch-empty__p">Create a key for agents that submit records.</p>
          <button type="button" className="pv-btn pv-btn--line pv-btn--sm" onClick={() => setCreateOpen(true)}>
            <span className="zo-t">+ Create my first key</span>
          </button>
        </div>
      ) : (
        <ul className="ch-keys">
          {keys.map((apiKey) => (
            <li key={apiKey.id} className={`ch-key${apiKey.isActive ? "" : " is-off"}`}>
              <div className="ch-key__main">
                <div className="ch-key__top">
                  <span className="ch-key__name">
                    {apiKey.name}
                  </span>
                  <span
                    className={`pv-tag ${apiKey.isActive ? "pv-tag--ok" : "pv-tag--q"}`}
                  >
                    <span className="zo-t">{apiKey.isActive ? "Active" : "Inactive"}</span>
                  </span>
                </div>
                <span className="ch-key__prefix">
                  {apiKey.prefix}
                </span>
                <span className="ch-key__usage">
                  {apiKey.requestCount ?? 0} request{(apiKey.requestCount ?? 0) !== 1 ? "s" : ""} ·{" "}
                  Created {format(new Date(apiKey.createdAt), "MMM d, yyyy")}
                  {apiKey.lastUsedAt
                    ? ` · Last used ${format(new Date(apiKey.lastUsedAt), "MMM d, yyyy")}`
                    : " · Never used"}
                </span>
              </div>

              <div className="ch-key__actions">
                <button
                  type="button"
                  className="pv-btn pv-btn--ghost pv-btn--sm"
                  onClick={() => rotateMutation.mutate(apiKey.id)}
                  disabled={rotateMutation.isPending || !apiKey.isActive}
                >
                  <PvIcon name="refresh" className={rotateMutation.isPending ? "ch-spin" : undefined} />
                  <span className="zo-t">Rotate</span>
                </button>
                <button
                  type="button"
                  className="pv-btn pv-btn--ghost pv-btn--sm ch-btn-danger"
                  onClick={() => setDeleteTargetId(apiKey.id)}
                  disabled={deleteMutation.isPending}
                >
                  <PvIcon name="close" />
                  <span className="zo-t">Delete</span>
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <Dialog open={createOpen} onOpenChange={(open) => { if (!open) { setCreateOpen(false); setNewKeyName(""); } }}>
        <DialogContent className="sm:max-w-md ch-dialog">
          <DialogHeader>
            <DialogTitle>Create API key</DialogTitle>
            <DialogDescription>
              Name this key for the agent or service that will use it.
            </DialogDescription>
          </DialogHeader>
          <form id="create-api-key" className="space-y-2" onSubmit={(event) => { event.preventDefault(); handleCreate(); }}>
            <Label htmlFor="key-name">Key name</Label>
            <Input
              id="key-name"
              placeholder="e.g. My LangChain agent"
              value={newKeyName}
              onChange={(e) => setNewKeyName(e.target.value)}
              required
              autoFocus
            />
          </form>
          <DialogFooter>
            <button type="button" className="pv-btn pv-btn--ghost" onClick={() => { setCreateOpen(false); setNewKeyName(""); }}>
              <span className="zo-t">Cancel</span>
            </button>
            <button
              type="submit"
              className="pv-btn pv-btn--accent"
              form="create-api-key"
              disabled={!newKeyName.trim() || createMutation.isPending}
            >
              <span className="zo-t">{createMutation.isPending ? "Creating..." : "Create key"}</span>
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleteTargetId} onOpenChange={(open) => { if (!open) setDeleteTargetId(null); }}>
        <AlertDialogContent className="ch-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete API key?</AlertDialogTitle>
            <AlertDialogDescription>
              The key <strong>{deleteTarget?.name}</strong>{" "}
              (<code className="ch-code">{deleteTarget?.prefix}</code>) will stop working immediately. Update agents using it before deleting it.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="ch-danger-action"
              onClick={() => deleteTargetId && deleteMutation.mutate(deleteTargetId)}
            >
              {deleteMutation.isPending ? "Deleting..." : "Delete key"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {keyReveal && <KeyRevealDialog state={keyReveal} onClose={() => setKeyReveal(null)} />}
    </CabinetPanel>
  );
}
