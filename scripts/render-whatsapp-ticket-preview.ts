/**
 * Renders a clearly marked SPECIMEN ticket with the production renderer (no database, no network).
 * deno run --node-modules-dir=none --allow-env --allow-read --allow-write scripts/render-whatsapp-ticket-preview.ts <out.png>
 */
import { renderTicketPng } from "../supabase/functions/whatsapp-webhook/ticketImage.ts";
import { chatTicketQrPayload, qrMatrix } from "../supabase/functions/whatsapp-webhook/ticketQr.ts";

const id = "00000000-0000-4000-8000-00000000e5e5"; // not a real ticket
const payload = chatTicketQrPayload(id);
const started = performance.now();
const png = await renderTicketPng({
  eventTitle: "Festival Bobo Ambiance – 5e édition",
  dateLabel: "sam. 26 déc. 2026",
  timeLabel: "16:00",
  place: "Maison de la Culture de Bobo-Dioulasso",
  tierName: "Entrée Standard",
  holder: "Nom de l'acheteur",
  price: 1000,
  ticketCode: "SPECIMEN",
  orderCode: "TEST0000",
  index: 1,
  total: 1,
  qr: qrMatrix(payload),
  specimen: true,
});
const out = Deno.args[0] || "wa-ticket-preview.png";
await Deno.writeFile(out, png);
console.log(JSON.stringify({ out, bytes: png.length, ms: Math.round(performance.now() - started), payload }));
