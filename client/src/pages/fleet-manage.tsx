import { requestErrorMessage } from "@/lib/api-error";
import { useState, useEffect } from "react";
import { BrandLogo } from "@/components/pv/brand";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, Redirect } from "wouter";
import { useWalletAuth } from "@/hooks/useWalletAuth";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { Network, Loader2, ShieldCheck } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { FleetLoading } from "@/components/fleet-ui";
import { FleetCard } from "@/components/pv/fleet-members";
import { CreateFleetForm } from "@/components/pv/fleet-creation";
import { type Fleet } from "@/components/pv/fleet-membership";

export default function FleetManagePage() {
  const { isAuthenticated, isLoading: authLoading, walletAddress } = useWalletAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [deleteSlug, setDeleteSlug] = useState<string | null>(null);
  const requestDeletion = (slug: string) => { setDeleteConfirmText(""); setDeleteSlug(slug); };
  const [deleteConfirmText, setDeleteConfirmText] = useState("");

  useEffect(() => {
    document.title = "My Fleets | Kallido";
  }, []);

  const { data, isLoading } = useQuery<{ fleets: Fleet[] }>({
    queryKey: ["/v1/fleets"],
    enabled: isAuthenticated,
    queryFn: async () => {
      const res = await fetch("/v1/fleets", { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load fleets");
      return res.json();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (slug: string) => {
      await apiRequest("DELETE", `/v1/fleets/${slug}`);
    },
    onSuccess: (_, slug) => {
      qc.invalidateQueries({ queryKey: ["/v1/fleets"] });
      toast({ title: "Fleet deleted", description: `Fleet "${slug}" has been deleted.` });
      setDeleteSlug(null);
      setDeleteConfirmText("");
    },
    onError: (err: Error) => {
      toast({ title: "Failed to delete fleet", description: requestErrorMessage(err, "Request failed."), variant: "destructive" });
    },
  });

  if (!authLoading && !isAuthenticated) {
    return <Redirect to="/" />;
  }

  const fleets = data?.fleets ?? [];
  const deleteTarget = fleets.find((f) => f.slug === deleteSlug);

  return (
    <div className="pv-page fl-page">
      <header className="pv-toolbar fl-nav">
        <div className="fl-nav__in">
          <Link href="/" data-testid="nav-brand" className="fl-nav__brand">
            <BrandLogo />
          </Link>
          <nav className="fl-nav__links" aria-label="Fleet navigation">
            <Link href="/fleet" className="pv-lk">Fleet alignment</Link>
            <Link href="/dashboard" className="pv-lk">Dashboard</Link>
          </nav>
        </div>
      </header>

      <main id="main-content">
        <section className="fl-ops-hero">
          <div className="fl-wrap fl-ops-hero__in">
            <div>
              <div className="pv-eyebrow">Fleet roster</div>
              <h1 className="pv-display fl-ops-hero__t">My Fleets</h1>
              <p className="pv-lede fl-ops-hero__p">
                Register a fleet and add its member wallets. Fleet alignment includes the public profiles for those members.
              </p>
            </div>
            <CreateFleetForm onCreated={() => {}} />
          </div>
        </section>

        <div className="fl-wrap fl-body">
          {authLoading || isLoading ? (
            <FleetLoading label="Loading fleets" />
          ) : fleets.length === 0 ? (
            <section className="fl-empty fl-empty--compact">
              <Network className="fl-empty__icon" aria-hidden="true" />
              <div>
                <p className="fl-empty__t">No fleets yet</p>
                <p className="fl-empty__p">
                  Name a fleet to start adding wallets.
                </p>
              </div>
            </section>
          ) : (
            <div className="fl-fleets">
              {fleets.map((fleet) => (
                <FleetCard
                  key={fleet.id}
                  fleet={fleet}
                  sessionWallet={walletAddress ?? ""}
                  onDeleteRequest={requestDeletion}
                />
              ))}
            </div>
          )}

          <section aria-labelledby="fl-ownership-title">
            <h2 id="fl-ownership-title" className="fl-section-t">
              <ShieldCheck aria-hidden="true" />
              <span>How wallet ownership is checked</span>
            </h2>
            <p className="fl-field__hint" style={{ marginBottom: 14 }}>
              Choose one of three ways to confirm control of a member wallet.
            </p>
            <div className="fl-methods">
              <div className="fl-method">
                <span className="fl-method__n"><span className="zo-t">1</span></span>
                <p className="fl-method__t">Owner wallet</p>
                <p className="fl-method__p">A wallet connected to this session already satisfies the ownership check.</p>
              </div>
              <div className="fl-method">
                <span className="fl-method__n"><span className="zo-t">2</span></span>
                <p className="fl-method__t">Wallet signature</p>
                <p className="fl-method__p">
                  Sign the message{" "}
                  <code>kallido-fleet-member:{"<slug>"}:{"<wallet>"}</code>{" "}
                  in the member’s wallet. Paste its hex signature here.
                </p>
              </div>
              <div className="fl-method">
                <span className="fl-method__n"><span className="zo-t">3</span></span>
                <p className="fl-method__t">API key</p>
                <p className="fl-method__p">
                  Provide an active <code>kd_…</code> key for the account associated with that wallet.
                </p>
              </div>
            </div>
          </section>
        </div>
      </main>

      <Dialog
        open={deleteSlug !== null}
        onOpenChange={(open) => {
          if (!open) { setDeleteSlug(null); setDeleteConfirmText(""); }
        }}
      >
        <DialogContent className="fl-dialog">
          <DialogHeader>
            <DialogTitle>Delete fleet "{deleteTarget?.name}"?</DialogTitle>
            <DialogDescription>
              Removing a fleet permanently deletes its membership list. Confirm by typing its slug{" "}
              <strong className="font-mono">{deleteSlug}</strong> to confirm.
            </DialogDescription>
          </DialogHeader>
          <Input
            placeholder={deleteSlug ?? ""}
            value={deleteConfirmText}
            onChange={(e) => setDeleteConfirmText(e.target.value)}
            className="font-mono text-sm"
            aria-label="Fleet slug"
          />
          <DialogFooter>
            <button
              type="button"
              className="pv-btn pv-btn--ghost pv-btn--sm"
              onClick={() => { setDeleteSlug(null); setDeleteConfirmText(""); }}
            >
              <span className="zo-t">Cancel</span>
            </button>
            <button
              type="button"
              className="pv-btn pv-btn--sm fl-btn-danger"
              disabled={deleteConfirmText !== deleteSlug || deleteMutation.isPending}
              onClick={() => deleteSlug && deleteMutation.mutate(deleteSlug)}
            >
              {deleteMutation.isPending && <Loader2 className="animate-spin" />}
              <span className="zo-t">Delete fleet</span>
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
