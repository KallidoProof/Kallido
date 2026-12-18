import PDFDocument from "pdfkit";
import QRCode from "qrcode";
import type { Anchor } from "@shared/schema";
import { getTxExplorerUrl } from "./blockchain";
import { getChainName } from "./solana";
import { CANONICAL_PUBLIC_ORIGIN } from "./publicOrigin";

const INK = "#0b0b0c";
const BLUE = "#3B6E00";
const GREY = "#55554F";
const RULE = "#C9CBD1";
const EDGE = 56;
const LABEL_WIDTH = 132;

type Page = PDFKit.PDFDocument;

// The built-in PDF fonts hold Latin characters only.
const printable = (value: string) => value.replace(/[^\n\x20-\x7e\xa0-\xff–—‘’“”•…]/gu, "?");

const utc = (value: Date | string) => `${new Date(value).toISOString().slice(0, 16).replace("T", " ")} UTC`;

function openDocument(title: string, heading: string, note: string) {
  const page: Page = new PDFDocument({ size: "A4", margin: EDGE, info: { Title: printable(title), Author: "Kallido" } });
  const chunks: Buffer[] = [];
  const finished = new Promise<Buffer>((resolve, reject) => {
    page.on("data", (chunk: Buffer) => chunks.push(chunk));
    page.on("end", () => resolve(Buffer.concat(chunks)));
    page.on("error", reject);
  });
  page.font("Courier-Bold").fontSize(9).fillColor(BLUE).text("KALLIDO / SOLANA LEDGER", { characterSpacing: 1 });
  page.moveDown(1.4).font("Times-Roman").fontSize(30).fillColor(INK).text(heading);
  page.moveDown(0.3).font("Helvetica").fontSize(10.5).fillColor(GREY).text(note, { lineGap: 3 });
  page.moveDown(1.2);
  return { page, finished };
}

function rule(page: Page, colour = RULE) {
  page.moveTo(EDGE, page.y).lineTo(page.page.width - EDGE, page.y).lineWidth(0.75).strokeColor(colour).stroke();
}

function field(page: Page, label: string, value: string, options: { mono?: boolean; link?: string } = {}) {
  const width = page.page.width - EDGE * 2 - LABEL_WIDTH;
  const text = printable(value);
  page.font(options.mono ? "Courier" : "Helvetica").fontSize(options.mono ? 8.8 : 10.5);
  const height = page.heightOfString(text, { width, lineGap: 2 });
  if (page.y + height + 24 > page.page.height - EDGE) page.addPage();
  rule(page);
  const top = page.y + 11;
  page.fillColor(options.link ? BLUE : INK)
    .text(text, EDGE + LABEL_WIDTH, top, { width, lineGap: 2, link: options.link, underline: Boolean(options.link) });
  page.font("Courier").fontSize(8).fillColor(GREY).text(label.toUpperCase(), EDGE, top + 1.5, { width: LABEL_WIDTH - 12 });
  page.x = EDGE;
  page.y = top + height + 9;
}

function section(page: Page, heading: string) {
  if (page.y + 72 > page.page.height - EDGE) page.addPage();
  page.font("Times-Roman").fontSize(17).fillColor(INK).text(heading, EDGE, page.y + 24);
  page.moveDown(0.5);
}

export async function generateRecordSheetPDF({ anchor, accountName, signerAddress }: {
  anchor: Anchor;
  accountName?: string;
  signerAddress?: string;
}): Promise<Buffer> {
  const recordUrl = `${CANONICAL_PUBLIC_ORIGIN}/record/${anchor.id}`;
  const explorerUrl = anchor.txHash ? getTxExplorerUrl(anchor.txHash) : null;
  const scanUrl = explorerUrl ?? recordUrl;
  const qr = await QRCode.toBuffer(scanUrl, { width: 320, margin: 0, color: { dark: INK, light: "#ffffff" } });

  const { page, finished } = openDocument(
    `Kallido record ${anchor.id}`,
    "Record sheet",
    "The SHA-256 fingerprint below was written to Solana in the memo of the transaction shown. It dates the fingerprint. It does not show who wrote the file or whether its contents are correct.",
  );
  field(page, "File", anchor.name);
  field(page, "SHA-256", anchor.hash, { mono: true });
  if (anchor.createdAt) field(page, "Submitted", utc(anchor.createdAt));
  if (anchor.finalizedAt) field(page, "Final", utc(anchor.finalizedAt));
  const author = anchor.author && anchor.author !== "AI Agent" ? anchor.author : null;
  if (author ?? accountName) field(page, "Author", (author ?? accountName)!);
  if (signerAddress) field(page, "Account", signerAddress, { mono: true });
  field(page, "Network", getChainName());
  if (anchor.txHash) field(page, "Transaction", anchor.txHash, { mono: true, link: explorerUrl ?? undefined });
  field(page, "Public record", recordUrl, { mono: true, link: recordUrl });
  rule(page, INK);

  if (page.y + 150 > page.page.height - EDGE) page.addPage();
  const top = page.y + 26;
  page.image(qr, EDGE, top, { width: 92 });
  const textX = EDGE + LABEL_WIDTH;
  const textWidth = page.page.width - EDGE - textX;
  page.font("Times-Roman").fontSize(17).fillColor(INK).text("Check this record", textX, top, { width: textWidth });
  page.moveDown(0.5).font("Helvetica").fontSize(10.5).fillColor(GREY).text(
    `1. Scan the code to open the ${explorerUrl ? "transaction" : "record"}.\n2. Compute SHA-256 for your copy of the file.\n3. Compare it with the fingerprint on this sheet and in the transaction memo.`,
    textX, page.y, { width: textWidth, lineGap: 4 },
  );
  page.end();
  return finished;
}

export async function generateAgentReportPDF({ wallet, agentName, trackRecord, endorsements, records }: {
  wallet: string;
  agentName: string | null;
  trackRecord: { grade: string; score: number; anchors_total: number; active_weeks_12: number };
  endorsements: Array<{ title: string; domain: string; framework: string; endorser_name: string; created_at: Date | string; expires_at: Date | string | null }>;
  records: Array<{ name: string; hash: string; status: string | null; created_at: Date | string }>;
}): Promise<Buffer> {
  const { page, finished } = openDocument(
    `Kallido agent report ${wallet}`,
    "Agent report",
    `Public data for this wallet as of ${utc(new Date())}.`,
  );
  const profileUrl = `${CANONICAL_PUBLIC_ORIGIN}/agent/${wallet}`;
  if (agentName) field(page, "Agent", agentName);
  field(page, "Wallet", wallet, { mono: true });
  field(page, "Track Record", `${trackRecord.score} / 100, ${trackRecord.grade}`);
  field(page, "Final records", String(trackRecord.anchors_total));
  field(page, "Active weeks", `${trackRecord.active_weeks_12} of the last 12`);
  field(page, "Profile", profileUrl, { mono: true, link: profileUrl });
  rule(page, INK);

  section(page, "Active endorsements");
  if (!endorsements.length) field(page, "None", "No active endorsements are listed for this agent.");
  for (const item of endorsements) {
    const dates = `${utc(item.created_at).slice(0, 10)}${item.expires_at ? ` to ${utc(item.expires_at).slice(0, 10)}` : ""}`;
    field(page, item.domain, `${item.title}\n${item.framework}. Issued by ${item.endorser_name}. ${dates}`);
  }

  section(page, "Public records, last 90 days");
  if (!records.length) field(page, "None", "No public records were created in this period.");
  for (const record of records) {
    field(page, utc(record.created_at).slice(0, 10), `${record.name}\n${record.hash}\nChain status: ${record.status ?? "pending"}`, { mono: true });
  }
  page.end();
  return finished;
}
