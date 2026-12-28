# WAGMI Gaming: PS5 rental booking page

Customers pick a plan, verify their ID with DigiLocker (Aadhaar, plus PAN if they have it),
and pay rent + refundable deposit through Razorpay. You see every booking in Supabase.

```
Customer's phone ──► Booking page (GitHub Pages, free)
                         │
                         ▼
              Booking API (Supabase Edge Function, new project, NOT BYOB)
                 │                    │                     │
                 ▼                    ▼                     ▼
       DigiLocker via Cashfree   Razorpay (orders,     Bookings table
       (Aadhaar / PAN check)     payment check)        (Supabase database)
```

**Safety built in**
- Prices come only from `supabase/functions/_shared/pricing.ts`. The page can't change what's charged.
- Every payment is checked twice: Razorpay's signature, then Razorpay's own record of the amount.
- No Aadhaar number and no PAN number is ever stored. We keep name, date of birth and address.
- The database can't be read from the internet: only the booking API can.
- All keys live in Supabase secrets. Nothing secret is in this code.
- Each ID check costs money, so: max 3 tries per booking, max 4 bookings per phone per day,
  and a daily cap (`kyc_daily_cap`, default 40).
- A PS5 can't be double-booked (`rental_units` = how many you rent out at once, set to 6).

---

## Setup (about 45 minutes, once)

Do everything in **test mode** first. No real money moves until step 8.

### 1. Create a new Supabase project
1. Go to supabase.com → **New project**. Name: `wagmi-rental`. Region: **Mumbai**.
   Pick a strong database password and save it in your password manager.
   *Do not use the BYOB project.*
2. Open **SQL Editor** → **New query**. Paste everything from
   `supabase/migrations/001_rental_bookings.sql` → **Run**.
3. Note your **project ref**: the 20 letters in the address, e.g. `https://supabase.com/dashboard/project/abcdefghijklmnopqrst`.

### 2. Razorpay test keys
1. Razorpay Dashboard → switch the top toggle to **Test mode**.
2. **Account & Settings → API Keys → Generate Key**. Keep the window open for step 4.

### 3. Cashfree (for the DigiLocker ID check)
1. Sign up at cashfree.com (business account) and open **Secure ID** (Verification Suite).
2. Switch to **Test** environment → **Developers → API Keys** → generate a Client ID and Client Secret.
3. On the same page, **Generate Public Key** (two-factor via public key) and download the `.pem` file.
   This is needed because Supabase servers don't have a fixed IP address.
4. Check the price per DigiLocker verification in the Cashfree dashboard. You'll top up a Secure ID
   wallet before going live.

### 4. Add the keys to Supabase (never paste them in chat or in the code)
Supabase → your project → **Edge Functions → Secrets → Add new secret**. Add each:

| Name | Value |
|---|---|
| `RAZORPAY_KEY_ID` | Razorpay Key Id (starts `rzp_test_`) |
| `RAZORPAY_KEY_SECRET` | Razorpay Key Secret |
| `RAZORPAY_WEBHOOK_SECRET` | any long random password you make up (used again in step 6) |
| `CASHFREE_CLIENT_ID` | Cashfree Client ID |
| `CASHFREE_CLIENT_SECRET` | Cashfree Client Secret |
| `CASHFREE_PUBLIC_KEY` | open the `.pem` file in TextEdit and paste the whole thing |
| `CASHFREE_ENV` | `sandbox` |
| `SITE_URL` | `https://0xkrishnac7.github.io/wagmi-rental-booking/` |
| `ALLOWED_ORIGIN` | `https://0xkrishnac7.github.io` |

### 5. GitHub: publish the page and the API
1. github.com → **New repository** → name `wagmi-rental-booking`, Public, no README → Create.
2. Upload these files (or ask Claude to push them).
3. Repo → **Settings → Pages → Source: GitHub Actions**.
4. Repo → **Settings → Secrets and variables → Actions**:
   - **Secrets** tab → New: `SUPABASE_ACCESS_TOKEN` (supabase.com → your avatar → **Access Tokens → Generate**).
   - **Variables** tab → New: `SUPABASE_PROJECT_REF` = the 20 letters from step 1.
5. Repo → **Actions → deploy → Run workflow**. Green tick = live at
   `https://0xkrishnac7.github.io/wagmi-rental-booking/`.

### 6. Razorpay webhook (backup if a customer closes the page right after paying)
Razorpay (Test mode) → **Account & Settings → Webhooks → Add New Webhook**:
- URL: `https://<project-ref>.supabase.co/functions/v1/razorpay-webhook`
- Secret: the same value as `RAZORPAY_WEBHOOK_SECRET`
- Events: `payment.captured`, `order.paid`

### 7. Test it
Open the page on your phone and book. DigiLocker in Cashfree's test environment returns sample data.
At Razorpay checkout, pay with UPI ID `success@razorpay` or a Razorpay test card.
Check the booking in Supabase → **Table Editor → rental_bookings_staff**.

### 8. Go live
1. Razorpay → Live mode → generate live keys → replace `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET`.
   Add a live webhook (step 6 again, in Live mode).
2. Cashfree → finish business KYC, top up Secure ID wallet, Production keys + new public key →
   replace the three `CASHFREE_*` secrets and set `CASHFREE_ENV` = `production`.
3. If Razorpay asks for your website, give the booking page address.

---

## Day to day

| You want to… | Do this |
|---|---|
| See bookings | Supabase → Table Editor → `rental_bookings_staff` (newest first) |
| Mark picked up / returned | Table Editor → `rental_bookings` → set `status` to `active` / `returned` |
| Refund the deposit | Razorpay → Payments → search the booking code (e.g. WG-7K3P9) → **Refund** → Partial → deposit amount. Put the amount in `deposit_refunded_inr` |
| Deduct damage | Refund less than the deposit, note why in `staff_notes` |
| Pause online bookings | Table Editor → `rental_settings` → `bookings_open` = `false` |
| You get more rental PS5s | `rental_settings` → `rental_units` = how many |
| Require PAN too | `rental_settings` → `require_pan` = `true` |
| Change prices | Edit `supabase/functions/_shared/pricing.ts` and push (or ask Claude) |

Razorpay only lets you refund a payment within 6 months, so refund deposits for long rentals in time.

**Data:** delete the `id_*` fields of returned bookings once the deposit is settled and you no longer
need them (Table Editor, or ask Claude to add an automatic clean-up).

## For developers
- `supabase/functions/_shared/app.ts`: API (`plans`, `start`, `kyc_start`, `status`, `create_order`, `verify_payment`)
- `tests/flow_test.ts`: `deno test -A tests/flow_test.ts`
- `tests/dev_server.ts` + `tests/browser_test.py`: full click-through with fake DigiLocker/Razorpay
