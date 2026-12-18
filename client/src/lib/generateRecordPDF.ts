import jsPDF from "jspdf";
import QRCode from "qrcode";

export interface RecordPDFData {
  fileName: string;
  fileHash: string;
  txHash: string;
  explorerUrl: string;
  authorName: string;
  anchorDate: string;
}

export async function generateRecordPDF(data: RecordPDFData): Promise<void> {
  const sheet = new jsPDF();
  const margin = 20;
  const width = sheet.internal.pageSize.getWidth() - margin * 2;
  let y = 28;
  function text(value: string, size: number, face = "helvetica") {
    sheet.setFont(face, "normal");
    sheet.setFontSize(size);
    for (const line of sheet.splitTextToSize(value, width)) {
      if (y > 272) { sheet.addPage(); y = 24; }
      sheet.text(line, margin, y);
      y += size * 0.48;
    }
  }

  sheet.setTextColor("#3B6E00");
  text("KALLIDO   /   SOLANA LEDGER", 10, "courier");
  sheet.setTextColor("#0b0b0c");
  text("Record sheet", 26, "times");
  sheet.setDrawColor("#3B6E00");
  sheet.line(margin, y, margin + width, y);
  for (const [label, value] of [
    ["RECORD CREATED", data.anchorDate], ["FILE", data.fileName], ["AUTHOR", data.authorName],
    ["SHA-256 FINGERPRINT", data.fileHash], ["TRANSACTION", data.txHash || "Pending"],
  ]) {
    y += 7;
    text(label, 9, "courier");
    text(value, 12);
  }
  if (data.explorerUrl) {
    if (y > 226) { sheet.addPage(); y = 24; }
    const qr = await QRCode.toDataURL(data.explorerUrl, { width: 192, margin: 2 });
    sheet.addImage(qr, "PNG", margin, y + 6, 32, 32);
    y += 45;
    text("Scan to open the transaction. Match its ID and memo digest to this sheet, then compare the fingerprint of your original file.", 10);
  }
  sheet.save(`${data.fileName.replace(/\.[^/.]+$/, "")}_kallido_record_sheet.pdf`);
}
