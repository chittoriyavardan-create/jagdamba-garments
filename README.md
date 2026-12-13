# Jagdamba Garments – Billing & Customer Ledger Upgrade

This is an upgrade of the existing Phase 1 React + Supabase project. It preserves the existing `profiles`, `businesses`, `customers`, and `payments` tables and adds item-wise billing.

## Included
- Supabase email/password sign-in and existing Owner/Staff accounts.
- Customer ledger: opening balance + bills - received payments.
- Item-wise bills with product name, quantity, rate, discount, amount received, and balance due.
- Purchase history per customer and sales list.
- Printable invoice; use the browser's **Save as PDF** option in the print dialog.
- Payment entry and payment history.
- WhatsApp due-reminder draft: opens WhatsApp with the customer's number and a prefilled reminder. The user must press Send.
- Hindi/English browser voice calculator and voice item entry (say: `Shirt 2 800`).
- Cloud database and tenant-scoped RLS.

## Upgrade steps (important)
1. Keep a backup of the current project folder.
2. Extract this ZIP over your existing `Jagdamba_Garments_Phase1` folder and allow files to be replaced. Do not delete your `.env` file.
3. Open Supabase Dashboard → SQL Editor.
4. Open `billing-migration.sql`, copy the complete contents, paste into SQL Editor and press **Run once**. This is an additive migration; do not run the original `supabase-schema.sql` again.
5. In the project folder, open Terminal and run:
   ```bash
   npm install
   npm run dev
   ```
6. Sign in with the existing Owner account. Refresh the app if the dashboard was already open.
7. Open **Billing**, create a test customer and test bill, then check **Sales**, the customer's purchase history, and the outstanding balance. Use test data first.

## Environment
The `.env` file in the project root must contain the Supabase Project URL and the public anon/publishable key:

```env
VITE_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
VITE_SUPABASE_ANON_KEY=YOUR_PUBLIC_ANON_OR_PUBLISHABLE_KEY
```

Never put the Supabase `service_role` or secret key in the frontend `.env` file.

## Voice and WhatsApp limitations
- Voice input is browser speech recognition. Google Chrome on a supported device is recommended; allow microphone permission. Voice item format is **item name, quantity, rate**, for example `Shirt 2 800`.
- The calculator handles spoken arithmetic such as `800 plus 1200`, `2500 minus 500`, `400 multiply 3`. It is a voice calculator, not a general-purpose AI model.
- WhatsApp reminders currently open a prefilled WhatsApp chat. Fully automatic scheduled messages (without staff pressing Send) require the official WhatsApp Business Platform/API, business verification, approved templates, and a server-side integration. Do not put API tokens in frontend code.
- Invoice printing uses the browser print dialog. Choose **Save as PDF** to save a PDF file.

## Security note
The SQL migration uses Supabase Row Level Security and a database function that saves the bill, line items, and immediate payment in one transaction. Test with sample records before entering real customer information. Existing staff permissions remain those of the Phase 1 setup; more granular staff permissions and audit logs should be added before broad staff rollout.
