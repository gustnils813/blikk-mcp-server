# Koppla Blikk till ChatGPT – kom igång

Den här guiden är för den som är **administratör i Blikk**. Den tar ungefär 20 minuter. När ni är klara kan alla i företaget ställa frågor om projekt, timmar, kunder och fakturor direkt i ChatGPT (eller Claude).

Kopplingen kan bara **läsa** i Blikk. Den kan inte ändra, skapa eller ta bort något.

---

## Steg 1: Skapa en API-applikation i Blikk

1. Logga in i Blikk som administratör.
2. Gå till **Integrationer → API-applikationer** och skapa en ny applikation, till exempel med namnet *ChatGPT*.
3. **IP-adresser:** tillåt alla IP-adresser (lämna listan tom om det går).
   Går det inte att spara utan en IP-adress? Stanna här och hör av er till den som levererade kopplingen, eftersom tjänsten då behöver köras på en server med fast IP-adress.
4. **Behörigheter:** kryssa bara i läsbehörigheter (de som slutar på *_Read*):
   - Project_Read, Timereport_Read, Contact_Read, Invoice_Read
   - Offer_Read, Opportunity_Read, Task_Read, MaterialReport_Read, Planning_Read
   - SupplierInvoice_Read (valfritt: bara om ChatGPT ska se leverantörsfakturor)
   - läsbehörighet för användare, artiklar och registerdata (statusar, taggar, aktiviteter m.m.)

   Kryssa **inte** i något som slutar på *_Write*.
5. Spara. Kopiera **applikations-ID** och **hemlighet (secret)** och ha dem till hands en stund. Skicka dem inte via mejl eller chatt till någon.

## Steg 2: Skapa ett gratis Cloudflare-konto

Gå till [dash.cloudflare.com/sign-up](https://dash.cloudflare.com/sign-up) och skapa ett konto med företagets e-post. Gratisnivån räcker.

## Steg 3: Installera kopplingen

1. Klicka på knappen **Deploy to Cloudflare** i länken ni fått.
2. Logga in på Cloudflare och koppla ett GitHub-konto när det efterfrågas (Cloudflare lägger en kopia av koden där).
3. Fyll i tre fält:
   - **BLIKK_APP_ID**: applikations-ID från steg 1
   - **BLIKK_APP_SECRET**: hemligheten från steg 1
   - **ACCESS_CODE**: en kod som kollegorna skriver in **en gång** när de kopplar ChatGPT. Minst 12 tecken, gärna en lång slumpad fras, t.ex. *blå-hammare-vinter-41*. Dela den bara inom företaget.
4. Klicka **Deploy**. Efter en minut är tjänsten klar.

Hemligheterna lagras krypterat i ert eget Cloudflare-konto. Ingen kan läsa ut dem i efterhand, inte heller leverantören.

## Steg 4: Kontrollera att allt fungerar

Öppna adressen som Cloudflare visar, till exempel `https://blikk-mcp-server.ert-konto.workers.dev`.
Sidan ska säga **Setup looks complete** och visa en **Connector URL** som slutar på `/mcp`. Kopiera den.

Saknas något står det vilket värde som fattas. Lägg till det i Cloudflare under **Workers & Pages → blikk-mcp-server → Settings → Variables and Secrets**.

## Steg 5: Lägg till kopplingen i ChatGPT

**En gång, av ChatGPT-administratören** (Business/Enterprise):
Workspace settings → Permissions & roles → slå på **Create custom MCP servers**.

**Sedan i ChatGPT på webben:**
1. Gå till [chatgpt.com/plugins](https://chatgpt.com/plugins) → **Add** → **Create custom MCP server**.
2. Namn: *Blikk*. Server URL: er Connector URL från steg 4.
3. Autentisering: **OAuth**. Lämna Client ID och Client secret tomma.
4. Spara och anslut. Ett fönster öppnas: skriv in **åtkomstkoden** (ACCESS_CODE) och klicka **Allow**.

Kollegor gör steg 4 själva och anger samma åtkomstkod. De förblir inloggade så länge de använder kopplingen minst en gång i månaden.

## Prova

- *Hur många timmar har vi rapporterat per projekt i november?*
- *Vilka timmar på projekt 1042 är inte fakturerade än?*
- *Vad rapporterade Erik förra veckan?*
- *Vilka offerter har vi skickat i december och vad är de värda?*
- *Visa kontaktuppgifterna till Brf Solgläntan.*

---

## Om något behöver ändras

| Vad | Hur |
|---|---|
| **Stänga av allas åtkomst** (t.ex. om koden spridits) | Byt **ACCESS_CODE** i Cloudflare (Settings → Variables and Secrets). Alla loggas ut direkt och behöver ansluta igen med den nya koden. |
| **Stänga av kopplingen helt** | Ta bort API-applikationen i Blikk, eller ta bort Workern i Cloudflare. |
| **Ny Blikk-hemlighet** | Uppdatera **BLIKK_APP_SECRET** i Cloudflare. |
| **ChatGPT säger att en behörighet saknas** | Kryssa i den behörighet som nämns i meddelandet under API-applikationen i Blikk. |
| **ChatGPT säger att IP-adressen inte är tillåten** | API-applikationen i Blikk har en IP-lista. Tillåt alla IP-adresser (se steg 1). |

Kopplingen fungerar likadant i **Claude**: Inställningar → Connectors → *Add custom connector* med samma URL.
