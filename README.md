# Zapstation

Find an EV charger, book a time, pay, charge and get a receipt. Includes a console for whoever runs the stations.

A React app and an Express API, served as one Node process, with the data in Supabase (Postgres).

## Run it

Needs Node 22.12 or newer.

```sh
npm install
npm run dev          # http://localhost:5173
```

It starts in **demo mode**: eight made-up stations in Ahmedabad, codes shown on screen instead of texted, a pretend bank you can tell to approve or decline, and chargers that run 60 times faster than real time. To open the operator console, set `ADMIN_PHONES` in `.env` to your number before you sign up.

Until you connect Supabase, data is kept by a small built-in Postgres in `data/postgres`. Delete that folder to start again.

| Command | What it does |
| --- | --- |
| `npm test` | API tests. Set `TEST_DATABASE_URL` to run them on a real Postgres server instead of the built-in one, never on your Supabase project |
| `npm run build && npm run e2e` | Browser tests on phone and desktop sizes (run `npx playwright install chromium` once) |
| `npm run typecheck` | Type checks |
| `npm run build && npm start` | The production build, on port 4000 |

## Connect Supabase

1. Make a project at [supabase.com](https://supabase.com/dashboard), used for nothing else. **Choose the region your server is in**, which is Singapore with `render.yaml`. Every request talks to the database several times: a booking took about 0.05 s with the two side by side and 0.8 s with them 60 ms apart.
2. Press **Connect** at the top of the project and copy the **Session pooler** address. The direct address needs IPv6, which many hosts and home connections don't have.
3. Put it in `.env` as `DATABASE_URL`, with your database password in place of `[YOUR-PASSWORD]`. On Render, paste it into the service's environment page instead. It opens the whole database, so never commit it or put it in the app.
4. Start the server. It makes its tables the first time, and says what to fix if it can't connect.

Good to know:

- **Only the server can read the data.** Supabase also offers tables over the web to anyone with the project's public key. Row security is on with no rules, so that key sees nothing. Don't add rules unless you mean to change this. The app doesn't use Supabase's keys at all.
- **Backups.** The free plan has no automatic backups and pauses projects that go quiet. Use a paid plan before real bookings.
- **Changing tables.** Add a step to `MIGRATIONS` in `server/schema.ts` rather than editing them in the dashboard.
- **Logins, texts and photos** stay as they were: our own login with MSG91 codes, and station photos in the database. Supabase Auth and Storage are not used.

## Booking rules

They live in [`shared/domain.ts`](shared/domain.ts), used by both the app and the API.

- Slots are 30 minutes to 2 hours, up to 7 days ahead. An unpaid slot is held for 10 minutes.
- Drivers pay the most the slot could cost. After charging, what they didn't use goes to their wallet.
- Free to cancel or move until 30 minutes before. Later, or not plugged in within 15 minutes of the start, costs up to ₹50.
- If the charger is at fault, cancelling is always free.
- A port and half-hour can only be booked once. The database enforces it, not just the code.

## Design

The look and flow follow the [Zapstation case study](https://harshpatelux.vercel.app/work/zapstation). Colours, sizes and motion are variables at the top of `src/styles.css`, and the icons in `src/glyphs.ts` are from the design file. Blue, green and red are slightly deeper behind white text so it passes WCAG AA.

The two photos in `public/demo/` are illustrations and only appear on the made-up stations. Add real photos in the operator console under a station. Until then drivers see a small map.

## Going live

Set `DEMO_MODE=false`. The app then refuses to start until it has everything it needs. Copy `.env.example` for the full list.

1. **Hosting.** `render.yaml` sets up Render, and any host that keeps a Node process running works. Give it `DATABASE_URL` as above. Run one copy only: chargers stay connected to one process, and login limits are counted there.
2. **Payments.** A Razorpay account with KYC done. Point a webhook at `/api/webhooks/razorpay` for the `payment.captured` event.
3. **Texts.** An MSG91 account with a DLT-registered OTP template.
4. **Chargers.** Each must support OCPP 1.6 JSON over a secure websocket. Add the port in the operator console with a charger ID, and it shows the address and key to enter on the charger.
5. **Map.** OpenStreetMap's free tiles are fine for testing, not for a busy app. Set `VITE_TILE_URL` and `VITE_TILE_CREDIT` when building to use a paid provider.
6. **Legal.** The terms and privacy pages are drafts and say so. Have a lawyer review them, and ask about RBI's prepaid wallet rules before holding customers' money.

Razorpay, MSG91 and OCPP are tested against stand-ins, not the real services or a physical charger. Try each with real accounts and one real charger before taking customers.

## Where things are

- `src/` the app, one file per area in `src/screens/`
- `server/` the API: `bookings.ts` (slots, refunds, sessions), `payments.ts`, `chargers.ts` (OCPP), `auth.ts`, `db.ts` and `schema.ts` (Supabase)
- `tests/`, `e2e/` the tests
- `legacy/` the earlier PHP and ESP8266 prototype, kept for reference and not used
