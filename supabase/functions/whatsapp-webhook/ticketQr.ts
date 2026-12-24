/**
 * QR of a Temba ticket. The door scanner resolves the ticket by tickets.id, so the QR carries the
 * same signed payload as the web ticket (src/utils/ticketService.ts generateQRData) and the PDF
 * (_shared/ticketPdf.ts ticketQrPayload). It is NOT tickets.qr_code: that column holds "Temba:<uuid>"
 * with another uuid, which the scanner would not find. ticketImage_test.ts checks parity with the PDF.
 */
import QRCode from "npm:qrcode@1.5.4";
import type { QrMatrix } from "./ticketImage.ts";

function signature(data: string, secret: string): string {
  let hash = 0;
  const combined = data + secret;
  for (let i = 0; i < combined.length; i++) {
    hash = (hash << 5) - hash + combined.charCodeAt(i);
    hash = hash & hash;
  }
  return Math.abs(hash).toString(16);
}

export function chatTicketQrPayload(ticketId: string, now = Date.now()): string {
  const data = { id: ticketId, timestamp: now, version: "1.0" };
  const secret = Deno.env.get("VITE_TICKET_SECRET_KEY") || "default-secret-key";
  return btoa(JSON.stringify({ data, sig: signature(JSON.stringify(data), secret) }));
}

export function qrMatrix(value: string): QrMatrix {
  const { modules } = QRCode.create(value, { errorCorrectionLevel: "M" });
  return { size: modules.size, get: (row, col) => Boolean(modules.get(row, col)) };
}
