import { saveBlob } from "@/lib/download";
import { useFileDrop } from "@/hooks/use-file-drop";
import { usePolling } from "@/hooks/visible-polling";
import { apiErrorCode, apiErrorMessage } from "@/lib/api-error";
import { useState, useRef, useEffect } from "react";
import { useWalletAuth } from "@/hooks/useWalletAuth";
import { useToast } from "@/hooks/use-toast";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { hashFile } from "@/lib/hashUtils";
import { generateRecordPDF, type RecordPDFData } from "@/lib/generateRecordPDF";
import { fetchKallidoQuote, payKallido, formatKallido, KallidoPaymentError } from "@/lib/kallidoPayment";
import { useChainConfig } from "@/hooks/useChainConfig";
import { Link, useLocation } from "wouter";
import { WalletLoginModal } from "@/components/wallet-login-modal";
import { StatusIndicator } from "@/components/status-indicator";
import { PvIcon } from "@/components/pv/icons";
import { HashBlock, RecordTimeline } from "@/components/pv/record";
import { CabinetPayBar, CabinetSteps } from "@/components/cabinet-pay-chrome";

type AnchorData = Pick<RecordPDFData, "fileName" | "fileHash" | "authorName" | "anchorDate">
  & Partial<Pick<RecordPDFData, "txHash" | "explorerUrl">>
  & { id?: string; fileType: string; fileSize: number };

export default function Anchor() {
  const { toast } = useToast();
  const { user, isAuthenticated, isWalletConnected } = useWalletAuth();
  const { data: chainConfig } = useChainConfig();
  const { data: pricing } = useQuery<{ price_usd?: number; kallido?: { available?: boolean; reason?: string } }>({
    queryKey: ["/v1/pricing"],
  });
  const queryClient = useQueryClient();
  const [, setLocation] = useLocation();

  const [file, setFile] = useState<File | null>(null);
  const [fileHash, setFileHash] = useState<string>("");
  const [authorName, setAuthorName] = useState<string>("");
  const [isHashing, setIsHashing] = useState(false);
  const [hashProgress, setHashProgress] = useState<number>();
  const selected = useRef(0);
  const [anchorResult, setAnchorResult] = useState<AnchorData | null>(null);
  const [isSigning, setIsSigning] = useState(false);
  const [signatureStep, setSignatureStep] = useState<string>("");
  const [showWalletModal, setShowWalletModal] = useState(false);
  const [txConfirmed, setTxConfirmed] = useState(false);

  usePolling(Boolean(anchorResult?.id && anchorResult.txHash && !txConfirmed), 2000, async signal => {
    const response = await fetch(`/v1/records/${anchorResult!.id}`, { signal });
    if (!response.ok) return;
    const { status } = await response.json();
    if (signal.aborted) return;
    if (status === "failed") {
      toast({ title: "Transaction failed", description: "Solana reported a failed transaction. Retry the anchor.", variant: "destructive" });
      return false;
    }
    if (status === "final") {
      setTxConfirmed(true);
      toast({ title: "Anchor confirmed", description: "Solana finalized the transaction for this record." });
      queryClient.invalidateQueries({ queryKey: ["/api/anchors"] });
      return false;
    }
  }, false, anchorResult?.id);

  useEffect(() => {
    if (!user) return;
    const wallet = user.walletAddress;
    const fallback = wallet ? wallet.slice(0, 8) + "..." + wallet.slice(-6) : "";
    const fullName = user.firstName && user.lastName && [user.firstName, user.lastName].join(" ");
    setAuthorName(fullName || user.email || fallback);
  }, [user]);


  const MAX_FILE_SIZE_BYTES = 2 * 1024 * 1024 * 1024;

  function clearSelection() {
    selected.current++;
    setIsHashing(false);
    setFile(null);
    setFileHash("");
    setHashProgress(undefined);
  }

  const handleFileSelect = async (selectedFile: File) => {
    if (selectedFile.size > MAX_FILE_SIZE_BYTES) {
      toast({
        title: "File too large",
        description: "Choose a file of 2 GB or less.",
        variant: "destructive",
      });
      return;
    }
    const request = ++selected.current;
    setFileHash("");
    setFile(selectedFile);
    setIsHashing(true);
    setHashProgress(undefined);

    try {
      const hash = await hashFile(selectedFile, percent => {
        if (selected.current === request) setHashProgress(percent);
      });
      if (selected.current !== request) return;
      setFileHash(hash);
      setIsHashing(false);
    } catch {
      if (selected.current !== request) return;
      toast({
        title: "Error",
        description: "Unable to compute the file fingerprint",
        variant: "destructive",
      });
      setIsHashing(false);
      setFile(null);
    }
  };

  const { isDragging, dropHandlers } = useFileDrop(handleFileSelect);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    
    if (!file || !fileHash || !authorName) {
      toast({
        title: "Missing information",
        description: "Complete the required fields.",
        variant: "destructive",
      });
      return;
    }

    if (!isWalletConnected) {
      setShowWalletModal(true);
      return;
    }

    if (!user?.walletAddress) {
      toast({
        title: "Wallet required",
        description: "Connect a wallet to anchor this file.",
        variant: "destructive",
      });
      return;
    }

    setIsSigning(true);
    setTxConfirmed(false);
    setSignatureStep("Looking up this fingerprint…");

    try {
      const checkRes = await fetch(`/v1/records/by-hash/${encodeURIComponent(fileHash)}`);
      if (checkRes.ok) {
        const checkData = await checkRes.json();
        if (typeof checkData.record_id === "string") {
          setIsSigning(false);
          setSignatureStep("");
          toast({
            title: "Existing record found",
            description: "This fingerprint already has a record. Opening it now. No payment was taken.",
          });
          const safeUrl = `/record/${encodeURIComponent(checkData.record_id)}`;
          setLocation(safeUrl);
          return;
        }
      }

      setSignatureStep("Getting the live $KALLIDO quote…");
      const { priceUsd, kallido } = await fetchKallidoQuote();
      setSignatureStep(`Review the wallet payment of $${priceUsd} = ${formatKallido(kallido.price_kallido, kallido.decimals)} KALLIDO`);
      const paymentTxHash = await payKallido(user.walletAddress, kallido, setSignatureStep);

      setSignatureStep("Checking the transfer before writing the hash to Solana…");
      const body = {
        name: file.name,
        hash: fileHash,
        fileType: file.type || "unknown",
        fileSize: file.size,
        author: authorName,
        paymentTxHash,
      };
      let response: Response | null = null;
      for (let attempt = 0; attempt < 8; attempt++) {
        const r = await fetch("/api/anchors", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        if (r.status === 402) {
          const e = await r.clone().json().catch(() => ({}));
          const pending = e.error?.detail === "pending" || e.error?.detail === "Transaction not found on blockchain";
          if (pending || apiErrorCode(e) === "retry_later") {
            await new Promise(resolve => setTimeout(resolve, 1500));
            continue;
          }
        }
        response = r;
        break;
      }
      if (!response || !response.ok) {
        const e = response ? await response.json().catch(() => ({})) : {};
        if (apiErrorCode(e) === "record_exists" && typeof e.error?.record_id === "string") {
          toast({ title: "Existing record found", description: apiErrorMessage(e) });
          setLocation(`/record/${encodeURIComponent(e.error.record_id)}`);
          return;
        }
        const err = new Error(apiErrorMessage(e) || "The anchor failed. Retry with the payment you already made.");
        throw err;
      }

      const data = await response.json();

      queryClient.invalidateQueries({ queryKey: ["/api/anchors"] });
      queryClient.invalidateQueries({ queryKey: ["/api/auth/me"] });
      
      setAnchorResult({
        id: data.id,
        fileName: file.name,
        fileHash,
        fileType: file.type || "unknown",
        fileSize: file.size,
        authorName,
        txHash: data.txHash,
        explorerUrl: data.txUrl,
        anchorDate: data.createdAt ? new Date(data.createdAt).toISOString() : "Unavailable",
      });

      if (data.chainStatus === "confirmed") {
        setTxConfirmed(true);
      }

      toast({
        title: "Payment received",
        description: "The transfer was accepted. Check the record for final confirmation.",
      });
    } catch (error: any) {
      if (error instanceof KallidoPaymentError) {
        toast({ title: "Payment not completed", description: error.message, variant: "destructive" });
      } else {
        toast({
          title: "Could not anchor the file",
          description: error.message || "The service could not create the record.",
          variant: "destructive",
        });
      }
    } finally {
      setIsSigning(false);
      setSignatureStep("");
    }
  };

  const handleDownloadPDF = async () => {
    if (!anchorResult) return;

    try {
      const response = anchorResult.id && await fetch(`/v1/records/${anchorResult.id}/sheet.pdf`).catch(() => null);
      if (response && response.ok) {
        saveBlob(await response.blob(), anchorResult.fileName.replace(/\.[^/.]+$/, "") + "_kallido_record.pdf");
      } else {
        await generateRecordPDF({
          ...anchorResult,
          txHash: anchorResult.txHash ?? "",
          explorerUrl: anchorResult.explorerUrl ?? "",
        });
      }
      toast({ title: "PDF downloaded", description: "Record sheet saved" });
    } catch {
      toast({ title: "Could not save PDF", description: "Please try again.", variant: "destructive" });
    }
  };

  if (!isAuthenticated) {
    return null;
  }

  const bar = (
    <CabinetPayBar brandHref="/" brandTestId="nav-brand">
      <Link href="/rankings" className="pv-btn pv-btn--ghost pv-btn--sm cp-hide-sm">
        <span className="zo-t">Rankings</span>
      </Link>
      <Link href="/dashboard" className="pv-btn pv-btn--line pv-btn--sm">
        <span className="pv-arr" aria-hidden="true">←</span>
        <span className="zo-t">Back to dashboard</span>
      </Link>
    </CabinetPayBar>
  );

  if (anchorResult) {
    const explorerOrigin = chainConfig?.explorer_url ? new URL(chainConfig.explorer_url).origin : null;
    const safeExplorerUrl =
      anchorResult.explorerUrl && explorerOrigin && anchorResult.explorerUrl.startsWith(explorerOrigin + "/")
        ? anchorResult.explorerUrl
        : null;

    return (
      <div className="cp-page">
        {bar}

        <main id="main-content">
          <header className="cp-hero">
            <div className="cp-wrap">
              <div className="cp-hero__in">
                <div>
                  {txConfirmed ? (
                    <>
                      <div className="cp-kicker">
                        <StatusIndicator as="p" status="verified" className="mb-3 text-xs uppercase tracking-[0.16em]">Verified</StatusIndicator>
                      </div>
                      <h1 className="pv-display cp-hero__t" data-testid="text-record-title">Record confirmed</h1>
                      <p className="pv-lede cp-hero__p">
                        Solana finalized your file’s fingerprint.
                      </p>
                    </>
                  ) : (
                    <>
                      <div className="cp-kicker">
                        <StatusIndicator as="p" status="pending" className="mb-3 text-xs uppercase tracking-[0.16em]">Pending confirmation</StatusIndicator>
                      </div>
                      <h1 className="pv-display cp-hero__t" data-testid="text-record-title">Record submitted</h1>
                      <p className="pv-lede cp-hero__p">
                        Check the status here while the network processes the transaction.
                      </p>
                    </>
                  )}
                </div>
                <div className="cp-result__stamp">
                  {txConfirmed ? (
                    <StatusIndicator as="div" status="verified" className="mb-6 justify-center" data-testid="anchor-settled">
                      <PvIcon name="verify" />
                      <span>Transaction confirmed on blockchain</span>
                    </StatusIndicator>
                  ) : (
                    <StatusIndicator as="div" status="pending" className="mb-6 justify-center" data-testid="anchor-awaiting-finality">
                      <PvIcon name="refresh" className="cp-spin" />
                      <span>Waiting for blockchain confirmation...</span>
                    </StatusIndicator>
                  )}
                </div>
              </div>
              <RecordTimeline
                label="Anchor status"
                steps={[
                  { label: "Payment received", detail: "Your $KALLIDO transfer was verified", state: "done" },
                  {
                    label: "Transaction signature",
                    detail: anchorResult.txHash ? `${anchorResult.txHash.slice(0, 10)}…${anchorResult.txHash.slice(-6)}` : "Being prepared",
                    state: anchorResult.txHash ? "done" : "pending",
                  },
                  {
                    label: "Blockchain confirmation",
                    detail: txConfirmed ? "Finalized on Solana" : "Waiting for confirmation",
                    state: txConfirmed ? "done" : "pending",
                  },
                ]}
              />
            </div>
          </header>

          <div className="cp-wrap">
            <div className="cp-body">
              <section className="cp-panel" aria-labelledby="cp-details-title">
                <div className="cp-panel__head">
                  <h2 id="cp-details-title" className="cp-panel__t"><span className="zo-t">Record details</span></h2>
                </div>
                <div className="cp-rows">
                  <div className="cp-row">
                    <span className="cp-row__k">File name</span>
                    <p className="cp-row__v" style={{ fontWeight: 600 }} data-testid="text-record-name">{anchorResult.fileName}</p>
                  </div>
                  <div className="cp-row">
                    <span className="cp-row__k">SHA-256 hash</span>
                    <div className="cp-row__v"><HashBlock value={anchorResult.fileHash} testId="text-record-hash" /></div>
                  </div>
                  {anchorResult.txHash && (
                    <div className="cp-row">
                      <span className="cp-row__k">Transaction signature</span>
                      <div className="cp-row__v">
                        <HashBlock value={anchorResult.txHash} testId="text-record-txhash" />
                        {safeExplorerUrl ? (
                          <a href={safeExplorerUrl} target="_blank" rel="noopener noreferrer" className="pv-btn pv-btn--line pv-btn--sm" style={{ marginTop: 12 }}>
                            <PvIcon name="external" />
                            <span className="zo-t">View on explorer</span>
                          </a>
                        ) : null}
                      </div>
                    </div>
                  )}
                </div>
              </section>

              <aside className="cp-side" aria-label="Next steps">
                <div className="cp-actions" style={{ flexDirection: "column", alignItems: "stretch" }}>
                  <button
                    type="button"
                    onClick={handleDownloadPDF}
                    className="pv-btn pv-btn--accent"
                    disabled={!txConfirmed}
                  >
                    <PvIcon name="download" />
                    <span className="zo-t">{txConfirmed ? "Download PDF record sheet" : "PDF available after confirmation"}</span>
                  </button>
                  <button
                    type="button"
                    className="pv-btn pv-btn--line"
                    onClick={() => {
                      setAnchorResult(null);
                      setTxConfirmed(false);
                      clearSelection();
                    }}
                    data-testid="button-anchor-another"
                  >
                    <span className="zo-t">Anchor another file</span>
                  </button>
                  {anchorResult.id ? (
                    <a href={`/record/${anchorResult.id}`} className="pv-btn pv-btn--ghost" data-testid="link-public-record">
                      <span className="zo-t">Open public record</span>
                    </a>
                  ) : null}
                </div>
                <div className="cp-note">
                  <PvIcon name="clock" />
                  <div className="cp-note__b">
                    Return to your dashboard to open this record or download its sheet after confirmation.
                  </div>
                </div>
              </aside>
            </div>
          </div>
        </main>
      </div>
    );
  }

  const step1 = file && fileHash && !isHashing ? "done" : "now";
  const step2 = step1 !== "done" ? "next" : authorName ? "done" : "now";
  const step3 = step2 !== "done" ? "next" : isSigning ? "now" : "next";
  const kallidoOpen = pricing?.kallido?.available === true;

  return (
    <div className="cp-page">
      {bar}

      <main id="main-content">
        <header className="cp-hero">
          <div className="cp-wrap">
            <div className="cp-hero__in">
              <div>
                <div className="pv-eyebrow">New record</div>
                <h1 className="pv-display cp-hero__t">Anchor a file</h1>
                <p className="pv-lede cp-hero__p">
                  Give a file fingerprint an independent timestamp on Solana.
                </p>
              </div>
            </div>
            <CabinetSteps
              label="Steps to anchor a file"
              steps={[
                { label: "File selection", state: step1 },
                { label: "Author information", state: step2 },
                { label: "Sign and anchor", state: step3 },
              ]}
            />
          </div>
        </header>

        <div className="cp-wrap">
          <div className="cp-body">
            <div className="cp-col">
              <div className="cp-note" data-testid="notice-individual-anchor">
                <PvIcon name="agent" />
                <div>
                  <p className="cp-note__t">For individuals</p>
                  <p className="cp-note__b">
                    Choose this flow to anchor a local file from your wallet. Building an integration?{" "}
                    <Link href="/agents">Read the agent guide.</Link>
                  </p>
                </div>
              </div>

              {!isWalletConnected && (
                <div className="cp-note cp-note--bad" role="alert">
                  <PvIcon name="incident" />
                  <div>
                    <p className="cp-note__t">Wallet disconnected</p>
                    <p className="cp-note__b">
                      Reconnect your wallet to authorize payment and submit the hash.
                    </p>
                    <div className="cp-note__actions">
                      <button
                        type="button"
                        onClick={() => setShowWalletModal(true)}
                        className="pv-btn pv-btn--line pv-btn--sm"
                      >
                        <PvIcon name="wallet" />
                        <span className="zo-t">Reconnect wallet</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              <WalletLoginModal
                open={showWalletModal}
                onOpenChange={setShowWalletModal}
                redirectTo="/anchor"
              />

              <form onSubmit={handleSubmit} className="cp-col">
                <section className="cp-panel" aria-labelledby="cp-file-title">
                  <div className="cp-panel__head">
                    <h2 id="cp-file-title" className="cp-panel__t">
                      <span className="cp-panel__n"><span className="zo-t">1</span></span>
                      <span className="zo-t">File selection</span>
                    </h2>
                  </div>
                  <div className="cp-panel__b">
                    {!file ? (
                      <div
                        role="button"
                        tabIndex={0}
                        aria-label="Select a file or press Enter to browse"
                        {...dropHandlers}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            (e.currentTarget.querySelector('input[type="file"]') as HTMLInputElement)?.click();
                          }
                        }}
                        className={`cp-drop${isDragging ? " is-drag" : ""}`}
                      >
                        <span className="cp-drop__ic" aria-hidden="true"><PvIcon name="decision" /></span>
                        <p className="cp-drop__t">Drop a file here or browse</p>
                        <p className="cp-drop__s">Up to 2 GB · processed locally</p>
                        <input
                          type="file"
                          accept="*/*"
                          onChange={(e) => {
                            const selectedFile = e.target.files?.[0];
                            if (selectedFile) handleFileSelect(selectedFile);
                          }}
                          data-testid="anchor-file-picker"
                          aria-hidden="true"
                          tabIndex={-1}
                        />
                      </div>
                    ) : (
                      <>
                        <div className="cp-file">
                          <span className="cp-file__ic" aria-hidden="true"><PvIcon name="decision" /></span>
                          <div className="cp-file__b">
                            <p className="cp-file__n" data-testid="text-selected-name">{file.name}</p>
                            <p className="cp-file__s">{(file.size / 1024 / 1024).toFixed(2)} MB</p>
                          </div>
                          {isHashing ? (
                            <span className="cp-file__state" aria-label="Computing hash"><PvIcon name="refresh" className="cp-spin" /></span>
                          ) : (
                            <span className="cp-file__state is-ok" aria-label="Hash ready"><PvIcon name="check" /></span>
                          )}
                        </div>

                        {isHashing && (
                          <div className="cp-progress">
                            <div className="cp-progress__row">
                              <span>Computing SHA-256 hash...</span>
                              {hashProgress !== undefined && <span className="cp-progress__v">{hashProgress}%</span>}
                            </div>
                            <progress aria-label="File hashing progress" className="pv-progress" max={100} value={hashProgress} />
                          </div>
                        )}

                        {fileHash && !isHashing && (
                          <HashBlock value={fileHash} label="File fingerprint" testId="text-file-hash" />
                        )}

                        <div>
                          <button
                            type="button"
                            className="pv-btn pv-btn--ghost pv-btn--sm"
                            onClick={() => {
                              clearSelection();
                            }}
                          >
                            <span className="zo-t">Choose another file</span>
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                </section>

                {file && fileHash && (
                  <section className="cp-panel" aria-labelledby="cp-author-title">
                    <div className="cp-panel__head">
                      <h2 id="cp-author-title" className="cp-panel__t">
                        <span className="cp-panel__n"><span className="zo-t">2</span></span>
                        <span className="zo-t">Author information</span>
                      </h2>
                    </div>
                    <div className="cp-panel__b">
                      <div className="cp-field">
                        <label htmlFor="authorName" className="cp-label">Your name *</label>
                        <input
                          id="authorName"
                          className="cp-input"
                          value={authorName}
                          onChange={(e) => setAuthorName(e.target.value)}
                          placeholder="Enter your name"
                          required
                        />
                        <p className="cp-hint">This name appears on the record sheet.</p>
                      </div>
                    </div>
                  </section>
                )}

                {file && fileHash && (
                  <>
                    {pricing !== undefined && !kallidoOpen ? (
                      <div className="cp-note cp-note--warn" data-testid="notice-kallido-closed">
                        <PvIcon name="clock" />
                        <p className="cp-note__b">
                          File ready. Wallet signing becomes available when $KALLIDO payments open.
                        </p>
                      </div>
                    ) : null}
                    {isSigning && signatureStep ? (
                      <p className="cp-live" role="status" aria-live="polite">
                        <PvIcon name="refresh" className="cp-spin" />
                        <span>{signatureStep}</span>
                      </p>
                    ) : null}
                    <div className="cp-actions">
                      <Link href="/dashboard" className="pv-btn pv-btn--ghost">
                        <span className="zo-t">Cancel</span>
                      </Link>
                      <button
                        type="submit"
                        className="pv-btn pv-btn--accent"
                        disabled={!authorName || isSigning || (pricing !== undefined && !kallidoOpen)}
                        data-testid="button-anchor-submit"
                      >
                        {isSigning ? (
                          <>
                            <PvIcon name="refresh" className="cp-spin" />
                            <span className="zo-t">Processing...</span>
                          </>
                        ) : !isWalletConnected ? (
                          <>
                            <PvIcon name="wallet" />
                            <span className="zo-t">Connect wallet to anchor</span>
                          </>
                        ) : (
                          <>
                            <PvIcon name="wallet" />
                            <span className="zo-t">Pay and anchor</span>
                          </>
                        )}
                      </button>
                    </div>
                  </>
                )}
              </form>
            </div>

            <aside className="cp-side" aria-label="Price and payment">
              <section className="cp-panel">
                <div className="cp-panel__head">
                  <h2 className="cp-panel__t"><span className="zo-t">Price per record</span></h2>
                </div>
                <div className="cp-panel__b">
                  <div className="cp-price">
                    <span className="pv-stat cp-price__v" data-testid="text-anchor-price">
                      {typeof pricing?.price_usd === "number" ? `$${pricing.price_usd.toFixed(2)}` : "—"}
                    </span>
                    <span className="cp-price__k">paid in $KALLIDO</span>
                  </div>
                  <p className="cp-avail" data-testid="text-kallido-availability">
                    <span className={kallidoOpen ? "pv-led" : "pv-led pv-led--off"} aria-hidden="true" />
                    {pricing
                      ? kallidoOpen
                        ? "$KALLIDO payments are open"
                        : "$KALLIDO payments are not available yet."
                      : "Loading the current price…"}
                  </p>
                </div>
              </section>

              <section className="cp-panel">
                <div className="cp-panel__head">
                  <h2 className="cp-panel__t"><span className="zo-t">How it works</span></h2>
                </div>
                <div className="cp-panel__b">
                  <ol className="cp-how">
                    <li><span className="cp-how__n"><span className="zo-t">1</span></span><span>SHA-256 runs in your browser. The file stays on this device.</span></li>
                    <li><span className="cp-how__n"><span className="zo-t">2</span></span><span>Review the current quote and approve the $KALLIDO transfer in your wallet.</span></li>
                    <li><span className="cp-how__n"><span className="zo-t">3</span></span><span>After checking the transfer, Kallido writes the hash to Solana.</span></li>
                  </ol>
                </div>
              </section>
            </aside>
          </div>
        </div>
      </main>
    </div>
  );
}
