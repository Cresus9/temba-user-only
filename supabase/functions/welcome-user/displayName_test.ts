import { assertEquals } from "jsr:@std/assert@1";
import { welcomeDisplayName, welcomeInAppMessage } from "./displayName.ts";

Deno.test("never uses an email or phone as the name", () => {
  assertEquals(welcomeDisplayName("someone@gmail.com", ""), "");
  assertEquals(welcomeDisplayName("x@temba.temp", "Awa Ouédraogo"), "Awa Ouédraogo");
  assertEquals(welcomeDisplayName("+226 70 00 00 00", null), "");
  assertEquals(welcomeDisplayName("  Issa   Kaboré ", ""), "Issa Kaboré");
});

Deno.test("copy uses the first name or a plain greeting", () => {
  assertEquals(
    welcomeInAppMessage("Awa Ouédraogo"),
    "Bonjour Awa, bienvenue sur Temba. Découvrez les prochains événements et réservez vos billets en quelques instants.",
  );
  assertEquals(welcomeInAppMessage("").startsWith("Bonjour, bienvenue sur Temba."), true);
});
