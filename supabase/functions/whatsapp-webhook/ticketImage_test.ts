// deno test --node-modules-dir=none --allow-env --allow-read supabase/functions/whatsapp-webhook/ticketImage_test.ts
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import jsQR from "npm:jsqr@1.4.0";
import { ticketQrPayload } from "../_shared/ticketPdf.ts";
import { drawTicket } from "./ticketImage.ts";
import { chatTicketQrPayload, qrMatrix } from "./ticketQr.ts";

const ID = "00000000-0000-4000-8000-00000000e5e5";

Deno.test("same QR payload as the PDF and web ticket: signed base64 JSON with tickets.id", () => {
  const pdf = ticketQrPayload(ID);
  const { data } = JSON.parse(atob(pdf));
  assertEquals(chatTicketQrPayload(ID, data.timestamp), pdf);
  assertEquals(data.id, ID);
});

Deno.test("the QR drawn on the ticket decodes to the exact payload", () => {
  const payload = chatTicketQrPayload(ID);
  const { width, height, data } = drawTicket({
    eventTitle: "Festival Bobo Ambiance – 5e édition", dateLabel: "sam. 26 déc. 2026", timeLabel: "16:00", place: "Maison de la Culture",
    tierName: "Entrée Standard", holder: "Test", price: 1000, ticketCode: "SPECIMEN", index: 1, total: 1, qr: qrMatrix(payload), specimen: true,
  });
  const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let i = 0, j = 0; i < data.length; i += 3, j += 4) rgba.set(data.subarray(i, i + 3), j);
  // deno-lint-ignore no-explicit-any
  const found = (jsQR as any)(rgba, width, height);
  assert(found, "QR not found");
  assertEquals(found.data, payload);
});
