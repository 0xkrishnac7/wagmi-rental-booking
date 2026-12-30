# WAGMI Gaming: PS5 rental booking page

Customers pick a plan, add a photo or screenshot of their Aadhaar QR code, and pay rent +
refundable deposit through Razorpay. You see every booking in Supabase.

```
Customer's phone ──► Booking page (GitHub Pages, free)
                         │
                         ▼
              Booking API (Supabase Edge Function, new project, NOT BYOB)
                 │                    │                     │
                 ▼                    ▼                     ▼
       Aadhaar QR check          Razorpay (orders,     Bookings table
       (UIDAI signature, free)   payment check)        (Supabase database)
```

**Safety built in**
- Prices come only from `supabase/functions/_shared/pricing.ts`. The page can't change what's charged.
- Every payment is checked twice: Razorpay's signature, then Razorpay's own record of the amount.
- **ID check is free.** The customer's phone reads the Aadhaar secure QR; only the QR's number is sent.
  The server checks UIDAI's digital signature against UIDAI's own certificates (pinned in
  `supabase/functions/_shared/uidaiKeys.ts`), checks the customer is 18+, and flags if the mobile
  registered with Aadhaar or the name doesn't match what they typed (`id_phone_match`, `id_name_match`).
- Customers upload their Aadhaar in one field: up to 2 files (PDF, PNG or JPEG). e-Aadhaar PDFs are opened on
  their phone (they type the PDF password) and turned into images; the QR is read on the phone and checked
  on the server. Saved as `aadhaar-1.jpg` (and `aadhaar-2.jpg`). The photos are stored in the private `rental-docs` bucket (only you can see them).
- The database can't be read from the internet: only the booking API can.
- All keys live in Supabase secrets. Nothing secret is in this code.
- Max 4 bookings per phone number per day.
- Pick-up or delivery: delivery ₹200 one way, ₹300 both ways, free on 1 Week and 1 Month
  (`HANDOVER` in `pricing.ts`). Aadhaar photos, customer photos and address proofs go to a private storage bucket.
- A PS5 can't be double-booked (`rental_units` = how many you rent out at once, set to 6).

---

## Setup (about 45 minutes, once)

Do everything in **test mode** first. No real money moves until step 7.

### 1. Create a new Supabase project
1. Go to supabase.com → **New project**. Name: `wagmi-rental`. Region: **Mumbai**.
   Pick a strong database password and save it in your password manager.
   *Do not use the BYOB project.*
2. Open **SQL Editor** → **New query**. Paste everything from
   `supabase/migrations/001_rental_bookings.sql` → **Run**. Then the same for `002_aadhaar_qr.sql`, `003_server_grants.sql`, `004_form_fields.sql`, `005_aadhaar_photos.sql`, `006_address_check.sql`, `007_games.sql`, `008_terms.sql`, `009_upi_payment.sql` and `010_address_proof_check.sql`.
3. Note your **project ref**: the 20 letters in the address, e.g. `https://supabase.com/dashboard/project/abcdefghijklmnopqrst`.

### 2. Razorpay test keys
1. Razorpay Dashboard → switch the top toggle to **Test mode**.
2. **Account & Settings → API Keys → Generate Key**. Keep the window open for step 3.

### 3. Add the keys to Supabase (never paste them in chat or in the code)
Supabase → your project → **Edge Functions → Secrets → Add new secret**. Add each:

| Name | Value |
|---|---|
| `RAZORPAY_KEY_ID` | Razorpay Key Id (starts `rzp_test_`) |
| `RAZORPAY_KEY_SECRET` | Razorpay Key Secret |
| `RAZORPAY_WEBHOOK_SECRET` | any long random password you make up (used again in step 5) |
| `SITE_URL` | `https://gamingrental.wagmitribe.xyz/` |
| `ALLOWED_ORIGIN` | `https://0xkrishnac7.github.io,https://gamingrental.wagmitribe.xyz,https://gamingrentals.wagmitribe.xyz` (comma-separated list of site addresses) |

### 4. GitHub: publish the page and the API
1. github.com → **New repository** → name `wagmi-rental-booking`, Public, no README → Create.
2. Upload these files (or ask Claude to push them).
3. Repo → **Settings → Pages → Source: GitHub Actions**.
4. Repo → **Settings → Secrets and variables → Actions**:
   - **Secrets** tab → New: `SUPABASE_ACCESS_TOKEN` (supabase.com → your avatar → **Access Tokens → Generate**).
   - **Variables** tab → New: `SUPABASE_PROJECT_REF` = the 20 letters from step 1.
5. Repo → **Actions → deploy → Run workflow**. Green tick = live at
   `https://0xkrishnac7.github.io/wagmi-rental-booking/`, which now forwards to the custom domain
   **https://gamingrental.wagmitribe.xyz** (Hostinger DNS: CNAME `gamingrental` → `0xkrishnac7.github.io`;
   GitHub → Settings → Pages → Custom domain).

### 5. Razorpay webhook (backup if a customer closes the page right after paying)
Razorpay (Test mode) → **Account & Settings → Webhooks → Add New Webhook**:
- URL: `https://<project-ref>.supabase.co/functions/v1/razorpay-webhook`
- Secret: the same value as `RAZORPAY_WEBHOOK_SECRET`
- Events: `payment.captured`, `order.paid`

### 6. Test it
Open the page on your phone and book with your own Aadhaar QR.
At Razorpay checkout, pay with UPI ID `success@razorpay` or a Razorpay test card.
Check the booking in Supabase → **Table Editor → rental_bookings_staff**.

### 7. Go live
1. Razorpay → Live mode → generate live keys → replace `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET`.
   Add a live webhook (step 5 again, in Live mode).
2. If Razorpay asks for your website, give the booking page address.

---

## Day to day

| You want to… | Do this |
|---|---|
| See bookings | Supabase → Table Editor → `rental_bookings_staff` (newest first). At pick-up, check the Aadhaar shown matches `name`; look twice if `id_phone_match` or `id_name_match` is false |
| Mark picked up / returned | Table Editor → `rental_bookings` → set `status` to `active` / `returned` |
| See Aadhaar photos / customer photo / address proof | Supabase → **Storage → rental-docs** → folder named with the booking code |
| Refund the deposit | Razorpay → Payments → search the booking code (e.g. WG-7K3P9) → **Refund** → Partial → deposit amount. Put the amount in `deposit_refunded_inr` |
| Deduct damage | Refund less than the deposit, note why in `staff_notes` |
| Pause online bookings | Table Editor → `rental_settings` → `bookings_open` = `false` |
| You get more rental PS5s | `rental_settings` → `rental_units` = how many |
| Change prices or the games list | Edit `supabase/functions/_shared/pricing.ts` (`PLANS`, `PAID_GAMES`, `FREE_GAMES`) and push (or ask Claude) |
| Change the Terms & Conditions | Edit `web/terms.html`, bump `TERMS_VERSION` in `supabase/functions/_shared/app.ts`, and push (or ask Claude). Each booking records the version the customer agreed to (`terms_version`, `terms_accepted_ist` in `rental_bookings_staff`). |

Razorpay only lets you refund a payment within 6 months, so refund deposits for long rentals in time.

**Data:** delete the `id_*` fields of returned bookings once the deposit is settled and you no longer
need them (Table Editor, or ask Claude to add an automatic clean-up).

## For developers
- `supabase/functions/_shared/app.ts`: API (`plans`, `start`, `status`, `create_order`, `verify_payment`)
- `supabase/functions/_shared/aadhaarQr.ts`: Secure QR decode + UIDAI signature check
- `certs/` + `tools/make_uidai_keys.py`: UIDAI certificates → pinned keys (fingerprints checked)
- `tests/flow_test.ts`: `deno test -A tests/flow_test.ts`
- `tests/dev_server.ts` + `tests/browser_test.py`: full click-through with test-signed QRs and fake Razorpay

## Confirming UPI payments (daily staff task)

Customers pay by scanning the WAGMI Gaming PhonePe QR (`Q005748020@ybl`) and upload a screenshot.
The booking then shows status **`payment_submitted`** and the PS5 is held for **2 hours**.

1. Supabase → **Table Editor** → `rental_bookings_staff` → look for status `payment_submitted`.
2. Open the screenshot: **Storage** → `rental-docs` → the booking code folder → `payment.jpg`.
3. **Check the money in the PhonePe Business app or your bank**: same amount (`total_inr`), and the
   transaction ID on the screenshot. Never confirm from the screenshot alone; they can be faked.
4. If it's there: Table Editor → `rental_bookings` → that row → set `status` to **`paid`** and `paid_at`
   to now → Save. WhatsApp the customer that they're confirmed. If they reload the page they see "You're booked".
5. If it isn't there: WhatsApp the customer. If they can't show the payment, set `status` to `cancelled`.
6. Deposit refund after return: send it by UPI from PhonePe Business to the account they paid from,
   and put the amount in `deposit_refunded_inr`.

To switch back to Razorpay later, add the Supabase secret `PAYMENT_MODE` = `razorpay` (and live keys).

## Instagram DM bot (`ig-bot`)

Replies to **PS5 rental** enquiries with the booking link; café / unclear messages are left for the team.
How it decides: `supabase/functions/_shared/igIntent.ts` (English, Hinglish, Hindi/Marathi words; anyone who
opened the chat from the rental ad counts as rental). Max one bot reply per person per day, and it stays out of a
chat for 6 hours after a team member replies there.

- Log of every message and what the bot did: Supabase → Table Editor → **`ig_bot_recent`**.
- Turn the bot off: Edge Function secret `IG_BOT_ENABLED` = `false`.
- Webhook URL (Meta app → Instagram → Webhooks): `https://ipintcyoncyxthwvhrwi.supabase.co/functions/v1/ig-bot`, field **messages**.
- Secrets: `IG_ACCESS_TOKEN` (Instagram user token from the Meta app, renewed weekly by the bot and stored in
  `ig_bot_config`), `IG_APP_SECRET` (Instagram app secret), `IG_VERIFY_TOKEN` (any phrase, same as in Meta),
  `IG_ACCOUNT_ID` (optional), `IG_RENTAL_AD_IDS` (comma-separated ad IDs of rental ads).
- Backup inbox check every 2 minutes: run `012_ig_bot_poll.sql` once the token is saved.

## Telegram team alerts (`telegram-bot`)

Every booking that reaches "payment to confirm" is posted to the team's Telegram group with the payment screenshot
and buttons **✅ Mark paid** / **❌ Cancel** (each asks "are you sure?"). Marking paid updates the booking (customer's
page shows "You're booked") and gives a one-tap WhatsApp confirmation to send the customer. Unconfirmed after
90 minutes → reminder in the group.

Setup (once):
1. Run `013_telegram.sql`.
2. Telegram → @BotFather → `/newbot` → copy the token → Supabase → Edge Functions → Secrets → `TELEGRAM_BOT_TOKEN`.
3. Run `014_telegram_jobs.sql` (connects the bot and schedules reminders).
4. Add the bot to the team group, send `/id` in the group → save the number it replies with as secret `TELEGRAM_CHAT_ID`.
Only taps from that group are accepted.

## Customer emails (from wagmigaminglounge@gmail.com)

The site emails customers from WAGMI's Gmail:
- **Booking received**: right after they upload the payment screenshot.
- **Booking confirmed**: when someone taps **Mark paid** in the Telegram group (full details, pick-up/delivery, the 1-hour photo/video rule, deposit).
- **Booking cancelled**: when someone taps **Cancel** in Telegram.

The Telegram message then says "📧 Email sent to …" (or "use WhatsApp" if there was no email or it failed).
The team also gets an email for every new booking (all details + the payment screenshot attached) at
wagmigaminglounge@gmail.com, or at the address in the secret `TEAM_EMAIL` if you set one. Replying to it writes to the customer.
Sent emails appear in the Gmail account's **Sent** folder, and customer replies land in its inbox.

Setup (once): turn on 2-Step Verification for wagmigaminglounge@gmail.com, create an **App password**
at https://myaccount.google.com/apppasswords, and save it in Supabase → Edge Functions → Secrets as
`GMAIL_APP_PASSWORD`. Without it, no emails are sent (everything else works as before).
If the Gmail password is ever changed, Google cancels app passwords: make a new one and replace the secret.

## Automatic WhatsApp messages (Cloud API)

From WAGMI's WhatsApp number, two pre-approved "utility" templates (about ₹0.12 + GST each):
- `ps5_booking_confirmed`: sent when the team taps **Mark paid** in Telegram. The Telegram message then says
  "💬 WhatsApp confirmation sent" (if it failed, the manual WhatsApp button is still there).
- `ps5_return_reminder`: sent before the return time: when 30% of the rental is left on 12 Hours and 24 Hours,
  1 day before on 3 Days, 1 Week and 1 Month. Checked every 10 minutes by the existing reminder job.

The template wording is in `supabase/functions/_shared/whatsapp.ts` (WA_TEMPLATES): if you change it there,
change the template in WhatsApp Manager too (it needs Meta's approval again).
Secrets: `WA_TOKEN` (permanent system-user token) and `WA_PHONE_ID` (Phone number ID). Without them nothing is sent.

**How it runs now (free mode, no WA_TOKEN):** nothing is sent by Meta. Instead:
- after **Mark paid**, the Telegram message has a **💬 Send confirmation on WhatsApp** button;
- when a return reminder is due, the bot posts **⏰ Return reminder due** in the Telegram group with a
  **💬 Send reminder on WhatsApp** button.
One tap opens WhatsApp on the WAGMI phone with the message already typed; just hit Send.
Reminders never go out at night: a reminder due between 10 PM and 9 AM moves to 9 PM the evening before
(or 9 AM, if the rental hadn't started by 9 PM).

## When a customer can't book (safety nets)

- **🆘 Customer stuck alert (Telegram):** if the site refuses the same customer twice within 30 minutes, the
  group gets their name, phone and the reason. Call or WhatsApp them. Every refusal is also kept for 30 days in
  the `booking_issues` table (reason + Aadhaar QR *format* only, never its content).
- **Manual ID check (`KYC_MANUAL_FALLBACK`, on by default):** if the automatic Aadhaar check fails, the customer
  can still pay; Telegram/email say "⚠️ ID NOT auto-verified" with the Aadhaar photos. Set the secret to `off`
  for the strict automatic-only check.
- **Before every deploy**, GitHub runs a full booking in a real browser (phone + desktop, both ID modes) and
  checks every database table is granted to the server. If either fails, nothing goes live.
