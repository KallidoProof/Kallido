import type { IssuedEndorsement } from "@/lib/agent-labels";
import { AccountDetails } from "@/components/pv/account-details";
import { CATEGORY_LABELS, gradeClasses } from "@/lib/agent-labels";
import { requestErrorMessage } from "@/lib/api-error";
import { useEffect, useState } from "react";
import { useWalletAuth } from "@/hooks/useWalletAuth";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Link } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { useForm, Controller } from "react-hook-form";
import { apiRequest } from "@/lib/queryClient";
import { formatDistanceToNow } from "date-fns";
import { PvIcon, PvMark } from "@/components/pv/icons";
import { RecordMeter } from "@/components/pv/track-record";
import { CabinetBar, CabinetPanel, CabinetStat } from "@/components/cabinet-home-kit";


const DOMAIN_STYLES: Record<string, string> = {
  healthcare: "ch-tone-bad",
  finance:    "ledger-state-warning",
  legal:      "ch-tone-ink",
  security:   "ledger-state-warning",
  research:   "ch-tone-accent",
  other:      "ch-tone-mid",
};


const DOMAIN_LABELS = Object.fromEntries(Object.keys(DOMAIN_STYLES).map(key => [key, CATEGORY_LABELS[key]]));

interface TrackRecordPreview {
  score: number;
  grade: string;
  anchors_total: number;
  anchors_30d: number;
  active_weeks_12: number;
  activeEndorsements: number;
  first_anchor_at: string | null;
  last_anchor_at: string | null;
  walletAddress: string;
  isPublicProfile: boolean;
  hypotheticalRank: number;
  totalPublicAgents: number;
  agentName: string | null;
  agentCategory: string | null;
}

const NEXT_LEVEL_HINTS: Record<string, string> = {
  New: "Reach 25 to become Established",
  Established: "Reach 50 to become Proven",
  Proven: "Reach 75 to become Exemplary",
  Exemplary: "Maximum grade achieved",
};

const SECTIONS = [
  { id: "account", label: "Account information" },
  { id: "billing", label: "Billing and credits" },
  { id: "trial", label: "Transfer a trial key" },
  { id: "profile", label: "Agent public profile" },
  { id: "trust", label: "Track Record Preview" },
  { id: "endorsements", label: "Domain endorsements" },
];

interface AgentProfileForm {
  agentName: string;
  agentDescription: string;
  agentWebsite: string;
  agentCategory: string;
  isPublicProfile: boolean;
}

interface EndorsementForm {
  subjectWallet: string;
  endorser_name: string;
  domain: string;
  standard: string;
  title: string;
  description: string;
  expiresAt: string;
}

const emptyEndorsement: EndorsementForm = {
  subjectWallet: "", endorser_name: "", domain: "", standard: "", title: "", description: "", expiresAt: "",
};

function profileForm(user: ReturnType<typeof useWalletAuth>["user"]): AgentProfileForm {
  return {
    agentName: user?.agentName ?? "",
    agentDescription: user?.agentDescription ?? "",
    agentCategory: user?.agentCategory ?? "",
    agentWebsite: user?.agentWebsite ?? "",
    isPublicProfile: user?.isPublicProfile ?? false,
  };
}

export default function Settings() {
  const { user, isLoading: authLoading, isAuthenticated } = useWalletAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [showEndorseForm, setShowEndorseForm] = useState(false);
  const [trialApiKey, setTrialApiKey] = useState("");
  const [showClaimForm, setShowClaimForm] = useState(false);
  const [claimResult, setClaimResult] = useState<{ success: boolean; message: string; transferred?: { records: number; api_keys: number }; track_record_score?: { score: number; grade: string } } | null>(null);

  const claimMutation = useMutation({
    mutationFn: (key: string) =>
      apiRequest("POST", "/v1/trial/claim", { trial_api_key: key }),
    onSuccess: async (res: any) => {
      const data = await res.json();
      setClaimResult(data);
      setTrialApiKey("");
      qc.invalidateQueries({ queryKey: ["/api/auth/me"] });
      qc.invalidateQueries({ queryKey: ["/v1/track-record/preview"] });
      qc.invalidateQueries({ queryKey: ["/v1/rankings"] });
      if (user?.walletAddress) {
        qc.invalidateQueries({ queryKey: ["/v1/agents", user.walletAddress] });
      }
      toast({ description: data.message || "Trial account claimed successfully." });
    },
    onError: (err: any) => {
      const msg = requestErrorMessage(err, "Failed to claim trial account.");
      toast({ variant: "destructive", description: msg });
    },
  });

  const { data: agentData } = useQuery<{
    grade: string;
    score: number;
    anchors_total: number;
    anchors_30d: number;
  }>({
    queryKey: ["/v1/agents", user?.walletAddress],
    queryFn: () =>
      fetch(`/v1/agents/${user!.walletAddress}`).then((r) => {
        if (!r.ok) return null;
        return r.json();
      }),
    enabled: !!user?.walletAddress && !!user?.isPublicProfile,
    retry: false,
  });

  const { data: trackRecordPreview } = useQuery<TrackRecordPreview>({
    queryKey: ["/v1/track-record/preview"],
    enabled: isAuthenticated,
  });

  const { data: issuedEndorsements, isLoading: issuedLoading } = useQuery<IssuedEndorsement[]>({
    queryKey: ["/v1/endorsements/issued"],
    enabled: isAuthenticated,
  });

  const { register, handleSubmit, control, reset, watch, formState: { isDirty } } =
    useForm<AgentProfileForm>({ defaultValues: profileForm(user) });

  const {
    register: registerEndorse,
    handleSubmit: handleSubmitEndorse,
    control: controlEndorse,
    reset: resetEndorse,
    formState: { isSubmitting: isEndorsing, errors: errorsEndorse },
  } = useForm<EndorsementForm>({ defaultValues: emptyEndorsement });

  useEffect(() => {
    if (user) reset(profileForm(user));
  }, [user, reset]);

  const mutation = useMutation({
    mutationFn: (data: AgentProfileForm) => {
      const fields = Object.entries(data).map(([key, value]) => [key, value === "" ? null : value]);
      return apiRequest("PATCH", "/api/user/agent-profile", Object.fromEntries(fields));
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/auth/me"] });
      qc.invalidateQueries({ queryKey: ["/v1/agents", user?.walletAddress] });
      qc.invalidateQueries({ queryKey: ["/v1/rankings"] });
      toast({ description: "Agent profile saved." });
    },
    onError: () => {
      toast({ variant: "destructive", description: "Failed to save profile." });
    },
  });

  const endorseMutation = useMutation({
    mutationFn: (data: EndorsementForm) =>
      apiRequest("POST", "/v1/endorsements", {
        subjectWallet: data.subjectWallet,
        endorser_name: data.endorser_name,
        domain: data.domain,
        standard: data.standard,
        title: data.title,
        description: data.description || null,
        expiresAt: data.expiresAt ? new Date(data.expiresAt).toISOString() : null,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/v1/endorsements/issued"] });
      toast({ description: "Endorsement issued." });
      resetEndorse();
      setShowEndorseForm(false);
    },
    onError: (err: any) => {
      const msg = requestErrorMessage(err, "Could not issue the endorsement.");
      toast({ variant: "destructive", description: msg });
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/v1/endorsements/${id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/v1/endorsements/issued"] });
      toast({ description: "Endorsement revoked." });
    },
    onError: () => {
      toast({ variant: "destructive", description: "Could not revoke the endorsement." });
    },
  });

  const isPublic = watch("isPublicProfile");

  if (authLoading) {
    return (
      <div className="ch-page ch-loading" aria-busy="true">
        <PvMark className="ch-loading__mark" />
        <span className="ch-loading__bar" aria-hidden="true"><span /></span>
      </div>
    );
  }

  const activeEndorsements = issuedEndorsements?.filter((a) => a.status === "active") ?? [];
  const revokedEndorsements = issuedEndorsements?.filter((a) => a.status === "revoked") ?? [];

  return (
    <div className="ch-page">
      <CabinetBar>
        <Link href="/rankings" className="pv-lk">Rankings</Link>
        <Link href="/dashboard" className="pv-btn pv-btn--ghost pv-btn--sm">
          <span className="pv-arr">←</span>
          <span className="zo-t">Back to dashboard</span>
        </Link>
      </CabinetBar>

      <main id="main-content" className="ch-main">
        <header className="ch-hero">
          <div className="ch-wrap ch-hero__in">
            <div>
              <div className="pv-eyebrow">Account controls</div>
              <h1 className="pv-display ch-hero__t">Settings</h1>
              <p className="pv-lede ch-hero__p">Edit your profile, manage credits and review endorsements.</p>
            </div>
          </div>
        </header>

        <div className="ch-wrap ch-body">
          <div className="ch-settings">
            <nav className="ch-toc" aria-label="Settings sections">
              <div className="ch-toc__label"><span className="zo-t">Sections</span></div>
              {SECTIONS.filter((sec) => (sec.id === "trust" ? !!trackRecordPreview : sec.id === "endorsements" ? isAuthenticated : true)).map((sec) => (
                <a key={sec.id} href={`#${sec.id}`}>{sec.label}</a>
              ))}
            </nav>

            <div className="ch-panels">
              <AccountDetails user={user} />

              <CabinetPanel
                id="billing"
                num="02"
                icon="coins"
                tone="accent"
                title="Billing and credits"
                description="Prepay with Stripe or use x402 to pay per API request in USDC on Solana."
                testId="card-billing"
                action={
                  <Link href="/billing" className="pv-btn pv-btn--accent pv-btn--sm">
                    <span className="zo-t">View packs</span>
                  </Link>
                }
              >
                <p className="ch-hint">
                  Credits appear after the signed Stripe notification passes verification.
                </p>
              </CabinetPanel>

              <CabinetPanel
                id="trial"
                num="03"
                icon="key"
                title="Transfer a trial key"
                description="Claim the trial’s records and remaining credits with your connected wallet."
                testId="card-claim-trial"
                action={
                  !claimResult?.success && (
                    <button
                      type="button"
                      className="pv-btn pv-btn--line pv-btn--sm"
                      onClick={() => setShowClaimForm((v) => !v)}
                      aria-expanded={showClaimForm}
                    >
                      <span className="zo-t">{showClaimForm ? "Cancel" : "I have a trial key"}</span>
                      {!showClaimForm && <span className="pv-arr">↓</span>}
                    </button>
                  )
                }
              >
                {(showClaimForm || claimResult?.success) ? (
                  claimResult?.success ? (
                    <div className="ch-success">
                      <PvIcon name="check" />
                      <div className="ch-success__b">
                        <p><strong>{claimResult.message}</strong></p>
                        {claimResult.transferred && (
                          <p>
                            Transferred: <b>{claimResult.transferred.records} record(s)</b> and{" "}
                            <b>{claimResult.transferred.api_keys} API key</b>.
                          </p>
                        )}
                        {claimResult.track_record_score && (
                          <p>
                            Track Record updated to <b>{claimResult.track_record_score.score} pts</b>{" "}
                            ({claimResult.track_record_score.grade})
                          </p>
                        )}
                        <div className="ch-actions" style={{ justifyContent: "flex-start" }}>
                          <Link href="/dashboard" className="pv-btn pv-btn--accent pv-btn--sm">
                            <span className="zo-t">Open my records</span>
                          </Link>
                          <button
                            type="button"
                            className="pv-btn pv-btn--ghost pv-btn--sm"
                            onClick={() => { setClaimResult(null); setShowClaimForm(true); }}
                          >
                            <span className="zo-t">Claim another key</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="ch-form">
                      <div className="ch-control">
                        <Label htmlFor="trialApiKey">Trial API key</Label>
                        <Input
                          id="trialApiKey"
                          placeholder="kd_example_key"
                          value={trialApiKey}
                          onChange={(e) => setTrialApiKey(e.target.value)}
                          className="font-mono text-sm"
                        />
                        <p className="ch-hint">
                          Your trial key starts with <code>kd_</code>.
                          Get one via <code>POST /v1/agents</code>.
                        </p>
                      </div>
                      <div className="ch-actions">
                        <button
                          type="button"
                          className="pv-btn pv-btn--accent"
                          onClick={() => claimMutation.mutate(trialApiKey)}
                          disabled={claimMutation.isPending || !trialApiKey.startsWith("kd_")}
                        >
                          <span className="zo-t">{claimMutation.isPending ? "Claiming..." : "Claim & transfer"}</span>
                        </button>
                      </div>
                    </div>
                  )
                ) : null}
              </CabinetPanel>

              <CabinetPanel
                id="profile"
                num="04"
                icon="agent"
                title="Agent public profile"
                description={
                  <>
                    Appear in the{" "}
                    <Link href="/rankings" className="ch-inline-link">agent rankings</Link>
                    . Final public records, activity and endorsements contribute to your score.
                  </>
                }
                action={
                  agentData && isPublic ? (
                    <span className={`ch-level ${gradeClasses[agentData.grade] ?? gradeClasses.New}`}>
                      {agentData.grade === "Exemplary" && <PvIcon name="verify" />}
                      <span className="zo-t">{agentData.grade} · {agentData.score} pts</span>
                    </span>
                  ) : undefined
                }
              >
                <form onSubmit={handleSubmit((data) => mutation.mutate(data))} className="ch-form">
                  <div className="ch-form__row">
                    <div className="ch-control">
                      <Label htmlFor="agentName">Agent name</Label>
                      <Input
                        id="agentName"
                        placeholder="e.g. trading-agent-demo"
                        maxLength={80}
                        {...register("agentName")}
                      />
                    </div>

                    <div className="ch-control">
                      <Label htmlFor="agentCategory">Category</Label>
                      <Controller
                        name="agentCategory"
                        control={control}
                        render={({ field }) => (
                          <Select value={field.value || ""} onValueChange={field.onChange}>
                            <SelectTrigger id="agentCategory">
                              <SelectValue placeholder="Select a category" />
                            </SelectTrigger>
                            <SelectContent>
                              {Object.entries(CATEGORY_LABELS).map(([k, v]) => (
                                <SelectItem key={k} value={k}>{v}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        )}
                      />
                    </div>
                  </div>

                  <div className="ch-control">
                    <Label htmlFor="agentDescription">Description</Label>
                    <Textarea
                      id="agentDescription"
                      placeholder="Describe the agent in 300 characters or fewer"
                      maxLength={300}
                      rows={3}
                      {...register("agentDescription")}
                    />
                  </div>

                  <div className="ch-control">
                    <Label htmlFor="agentWebsite">Website / repo URL</Label>
                    <Input
                      id="agentWebsite"
                      placeholder="https://github.com/you/your-agent"
                      type="url"
                      {...register("agentWebsite")}
                    />
                  </div>

                  <div className="ch-switch-row">
                    <div>
                      <p>Make my profile public</p>
                      <p>List this profile in the public agent rankings. You can turn visibility off later.</p>
                    </div>
                    <Controller
                      name="isPublicProfile"
                      control={control}
                      render={({ field }) => (
                        <Switch
                          aria-label="Make my profile public"
                          checked={field.value}
                          onCheckedChange={field.onChange}
                        />
                      )}
                    />
                  </div>

                  {isPublic && user?.walletAddress && (
                    <div className="ch-linkline">
                      <span>Public profile URL:</span>
                      <a
                        href={`/agent/${user.walletAddress}`}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        /agent/{user.walletAddress.slice(0, 14)}…
                        <PvIcon name="external" />
                      </a>
                    </div>
                  )}

                  <div className="ch-actions">
                    <button
                      type="submit"
                      className="pv-btn pv-btn--accent"
                      disabled={mutation.isPending || !isDirty}
                    >
                      <span className="zo-t">{mutation.isPending ? "Saving…" : "Save profile"}</span>
                    </button>
                  </div>
                </form>
              </CabinetPanel>

              {trackRecordPreview && (
                <CabinetPanel
                  id="trust"
                  num="05"
                  icon="rank"
                  title="Track Record Preview"
                  description="Track Record uses final public entries, activity, alignment, endorsements and confirmed incidents. The score ranges from 0 to 100."
                  testId="card-track-record-preview"
                >
                  <div className="ch-score">
                    <span className={`ch-level ${gradeClasses[trackRecordPreview.grade] ?? gradeClasses.New}`} data-testid="badge-grade">
                      {trackRecordPreview.grade === "Exemplary" && <PvIcon name="verify" />}
                      <span className="zo-t">{trackRecordPreview.grade}</span>
                    </span>
                    <span className="pv-stat ch-score__v" data-testid="text-record-score">{trackRecordPreview.score}</span>
                    <span className="ch-score__pts">pts · Current grade</span>
                  </div>

                  <div className="ch-meter">
                    <RecordMeter score={trackRecordPreview.score} />
                    <div className="ch-meter__scale" aria-hidden="true">
                      <span>0</span><span>Established 25</span><span>Proven 50</span><span>Exemplary 75</span>
                    </div>
                  </div>

                  <div className="ch-tiles">
                    <CabinetStat testId="stat-record-total" icon="decision" label="Total records" value={trackRecordPreview.anchors_total} />
                    <CabinetStat testId="stat-record-month" icon="clock" label="Last 30 days" value={trackRecordPreview.anchors_30d} />
                    <CabinetStat icon="chain" label="Active weeks (last 12)" value={trackRecordPreview.active_weeks_12} />
                    <CabinetStat testId="stat-endorsements" icon="record" label="Endorsements" value={trackRecordPreview.activeEndorsements} />
                  </div>

                  <div className="ch-callout">
                    {trackRecordPreview.isPublicProfile ? (
                      <span>
                        Currently ranked <b>#{trackRecordPreview.hypotheticalRank}</b>.{" "}
                        <Link href={`/agent/${trackRecordPreview.walletAddress}`}>
                          View public profile
                        </Link>
                      </span>
                    ) : (
                      <span>
                        If you go public, you'd rank <b>#{trackRecordPreview.hypotheticalRank}</b> out of{" "}
                        <b>{trackRecordPreview.totalPublicAgents}</b> agents.
                      </span>
                    )}
                  </div>

                  <div className="ch-callout ledger-state-warning">
                    {NEXT_LEVEL_HINTS[trackRecordPreview.grade] ?? NEXT_LEVEL_HINTS.New}
                  </div>
                </CabinetPanel>
              )}

              {isAuthenticated && (
                <CabinetPanel
                  id="endorsements"
                  num="06"
                  icon="record"
                  title="Domain endorsements"
                  description={
                    <>
                      Endorse another wallet in a specific domain. A public profile and three eligible final records are required. The strongest three endorsements count, up to 5 points each, weighted by endorser score. Reciprocal rings receive half weight.
                    </>
                  }
                  action={
                    <button
                      type="button"
                      className="pv-btn pv-btn--line pv-btn--sm"
                      data-testid="button-toggle-endorse-form"
                      aria-expanded={showEndorseForm}
                      onClick={() => setShowEndorseForm((v) => !v)}
                    >
                      <span className="zo-t">+ Add endorsement</span>
                    </button>
                  }
                >
                  {showEndorseForm && (
                    <form
                      onSubmit={handleSubmitEndorse((data) => endorseMutation.mutate(data))}
                      className="ch-form ch-endorse-form"
                      data-testid="form-issue-endorsement"
                    >
                      <p className="ch-sub">New endorsement</p>

                      <div className="ch-control">
                        <Label htmlFor="subjectWallet">Agent wallet address</Label>
                        <Input
                          id="subjectWallet"
                          placeholder="0x..."
                          {...registerEndorse("subjectWallet", {
                            required: "Wallet address is required",
                            validate: (v) =>
                              /^0x[0-9a-fA-F]{40}$/.test(v.trim()) ||
                              "Enter 0x followed by 40 hexadecimal digits",
                          })}
                        />
                        {errorsEndorse.subjectWallet && (
                          <p className="ch-error">{errorsEndorse.subjectWallet.message}</p>
                        )}
                      </div>

                      <div className="ch-control">
                        <Label htmlFor="endorser_name">Endorser or organization name</Label>
                        <Input
                          id="endorser_name"
                          data-testid="input-endorser-name"
                          placeholder="e.g. Sample audit team"
                          maxLength={120}
                          {...registerEndorse("endorser_name", { required: true })}
                        />
                      </div>

                      <div className="ch-form__row">
                        <div className="ch-control">
                          <Label htmlFor="domain">Domain</Label>
                          <Controller
                            name="domain"
                            control={controlEndorse}
                            rules={{ required: true }}
                            render={({ field }) => (
                              <Select value={field.value || ""} onValueChange={field.onChange}>
                                <SelectTrigger id="domain" data-testid="select-endorse-domain">
                                  <SelectValue placeholder="Select domain" />
                                </SelectTrigger>
                                <SelectContent>
                                  {Object.entries(DOMAIN_LABELS).map(([k, v]) => (
                                    <SelectItem key={k} value={k}>{v}</SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            )}
                          />
                        </div>

                        <div className="ch-control">
                          <Label htmlFor="standard">Standard / framework</Label>
                          <Input
                            id="standard"
                            data-testid="input-endorse-standard"
                            placeholder="e.g. ISO 27001"
                            maxLength={80}
                            {...registerEndorse("standard", { required: true })}
                          />
                        </div>
                      </div>

                      <div className="ch-control">
                        <Label htmlFor="endorseTitle">Endorsement title</Label>
                        <Input
                          id="endorseTitle"
                          data-testid="input-endorse-title"
                          placeholder="e.g. Reviewed access controls"
                          maxLength={200}
                          {...registerEndorse("title", { required: true })}
                        />
                      </div>

                      <div className="ch-control">
                        <Label htmlFor="endorseDescription">Description (optional)</Label>
                        <Textarea
                          id="endorseDescription"
                          data-testid="input-endorse-description"
                          placeholder="Add details about your review…"
                          maxLength={500}
                          rows={2}
                          {...registerEndorse("description")}
                        />
                      </div>

                      <div className="ch-control">
                        <Label htmlFor="expiresAt">Expiry date (optional)</Label>
                        <Input
                          id="expiresAt"
                          data-testid="input-endorse-expires"
                          type="date"
                          min={new Date().toISOString().split("T")[0]}
                          {...registerEndorse("expiresAt")}
                        />
                      </div>

                      <div className="ch-actions">
                        <button
                          type="button"
                          className="pv-btn pv-btn--ghost pv-btn--sm"
                          data-testid="button-cancel-endorse"
                          onClick={() => { setShowEndorseForm(false); resetEndorse(); }}
                        >
                          <span className="zo-t">Cancel</span>
                        </button>
                        <button
                          type="submit"
                          className="pv-btn pv-btn--accent pv-btn--sm"
                          disabled={endorseMutation.isPending || isEndorsing}
                          data-testid="button-submit-endorsement"
                        >
                          <span className="zo-t">{endorseMutation.isPending ? "Issuing…" : "Issue endorsement"}</span>
                        </button>
                      </div>
                    </form>
                  )}

                  {issuedLoading ? (
                    <div className="ch-loading__bar" aria-label="Loading endorsements"><span /></div>
                  ) : activeEndorsements.length === 0 && revokedEndorsements.length === 0 ? (
                    <p className="ch-hint" data-testid="text-no-endorsements">
                      No endorsements issued yet.
                    </p>
                  ) : (
                    <>
                      {activeEndorsements.length > 0 && (
                        <div className="ch-field">
                          <p className="ch-sub">Active</p>
                          <ul className="ch-atts">
                            {activeEndorsements.map((att) => (
                              <li key={att.id} className="ch-att" data-testid={`row-issued-endorsement-${att.id}`}>
                                <div className="ch-att__b">
                                  <span className="ch-att__t"><PvIcon name="record" />{att.title}</span>
                                  <div className="ch-att__row">
                                    <span className={`ch-domain ${DOMAIN_STYLES[att.domain] ?? DOMAIN_STYLES.other}`}>
                                      <span className="zo-t">{DOMAIN_LABELS[att.domain] ?? att.domain}</span>
                                    </span>
                                    <span className="ch-att__std">{att.framework}</span>
                                  </div>
                                  <p className="ch-att__m">→ {att.subject_wallet.slice(0, 10)}…{att.subject_wallet.slice(-8)}</p>
                                  <p className="ch-att__s">
                                    Issued {formatDistanceToNow(new Date(att.created_at), { addSuffix: true })}
                                    {att.expires_at ? ` · Expires ${formatDistanceToNow(new Date(att.expires_at), { addSuffix: true })}` : ""}
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  className="pv-btn pv-btn--ghost pv-btn--sm ch-btn-danger"
                                  data-testid={`button-revoke-endorsement-${att.id}`}
                                  disabled={revokeMutation.isPending}
                                  onClick={() => revokeMutation.mutate(att.id)}
                                  title="Revoke endorsement"
                                >
                                  <span className="zo-t">Revoke</span>
                                </button>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {revokedEndorsements.length > 0 && (
                        <div className="ch-field">
                          <p className="ch-sub">Revoked</p>
                          <ul className="ch-atts">
                            {revokedEndorsements.map((att) => (
                              <li key={att.id} className="ch-att is-revoked" data-testid={`row-revoked-endorsement-${att.id}`}>
                                <div className="ch-att__b">
                                  <span className="ch-att__t">{att.title}</span>
                                  <div className="ch-att__row">
                                    <span className={`ch-domain ${DOMAIN_STYLES[att.domain] ?? DOMAIN_STYLES.other}`}>
                                      <span className="zo-t">{DOMAIN_LABELS[att.domain] ?? att.domain}</span>
                                    </span>
                                    <span className="ch-att__std">{att.framework}</span>
                                  </div>
                                  <p className="ch-att__s">
                                    Revoked {att.revoked_at ? formatDistanceToNow(new Date(att.revoked_at), { addSuffix: true }) : ""}
                                  </p>
                                </div>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </>
                  )}
                </CabinetPanel>
              )}
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
