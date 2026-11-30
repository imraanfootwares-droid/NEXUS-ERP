# Switching the live website to the `nexus_app` database role

Until this is done, the live Worker is believed to sign in as the database owner
(not checked), which skips row level security.

## The short way

After step 2 (the release) is live, run this on the PC that has `.env.local` and the
signed-in `cf` tool, at a quiet time:

```powershell
npm run db:app-role
```

It does steps 1, 3 and 4: checks the roles, asks you to type `SWITCH`, gives
`nexus_app` a new password it never shows, tries that sign-in, updates the Worker
secret and checks the website. If anything fails after the password changes, it puts
the owner sign-in back by itself. Then do step 5. Running it again sets another new
password, and the website may show errors for under a minute. To go back later:

```powershell
npm run db:app-role -- --undo
```

## By hand

Do these steps in order.

## 1. Check the database first (Neon → SQL Editor)

```sql
-- Owner of the database functions that run with the owner's rights.
SELECT DISTINCT r.rolname, r.rolbypassrls
FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef;

-- The app's role, and any roles it belongs to.
SELECT rolname, rolcanlogin, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'nexus_app';
SELECT roleid::regrole FROM pg_auth_members WHERE member = 'nexus_app'::regrole;
```

Required:

- every owner in the first result has `rolbypassrls = true`. If not, **stop**: nobody
  could sign in after the switch.
- `nexus_app`: `rolcanlogin = true`, `rolsuper = false`, `rolbypassrls = false`.
- the last query returns no rows. A role made in the Neon console may belong to
  `neon_superuser`; if it does, stop.

## 2. Release the changes

Commit, then `npm run deploy`. It applies `db/migrations/0032_app_role_access.sql`
to the live database and then publishes the code. Both work while the Worker still
signs in as the owner. Do not switch the secret before both are live.

## 3. Give `nexus_app` a password

Use a long random password of letters and numbers. In the Neon SQL Editor:

```sql
ALTER ROLE nexus_app WITH PASSWORD 'paste-the-new-password';
```

## 4. Change the Worker secret

1. Cloudflare dashboard → Workers & Pages → `app` → Settings → Variables and Secrets.
2. For going back, privately save the owner's pooled address from Neon's **Connect**
   button (Cloudflare does not show a saved secret again).
3. Set `DATABASE_URL` to the same pooled (`-pooler`) host and database, with the user
   `nexus_app` and the new password:

   `postgresql://nexus_app:PASSWORD@HOST-pooler.REGION.aws.neon.tech/DBNAME?sslmode=require`

Leave `DATABASE_URL_UNPOOLED` / `DATABASE_URL_MIGRATE` in `.env.local` signed in as the
owner. Migrations and the command-line scripts need it. Never put the owner's address
back into the Worker.

## 5. Check straight away

- Sign in as the Super Admin: the customer list and one customer's payments open.
- Sign in as a shop: Home, Stock, Bills and Trash show the shop's data.
- On a test shop: make a bill, edit it, delete it, restore it. Record, edit and
  delete a purchase bill.
- Open a shop's public catalogue link.
- Platform → Infrastructure: run a backup.
- In the Neon SQL Editor, while using the site, the app's connections should show
  `nexus_app`: `SELECT usename, count(*) FROM pg_stat_activity GROUP BY 1;`

**To go back:** `npm run db:app-role -- --undo`, or put the owner's pooled address into
the secret. Nothing in the database needs undoing.

## What this protects, and what it does not

- A query that forgets to filter by business now returns only the signed-in
  business's rows.
- The Super Admin's screens, support sessions, sign-in, sign-up, public pages and the
  daily backup still see across businesses. They rely on the app's own filters.
- It is not a defence against someone who can run their own SQL as `nexus_app`: they
  could set the same "I am the Super Admin" flag the app sets.
- Visible change: when a shop's own user views something the Super Admin created
  during a support session, the Super Admin's name is left blank.

## Re-checking after later changes

`npm run test:app-role` runs the main web flows signed in as `nexus_app` on a
throwaway database, and fails if the code uses a table or function the role may not.
A new table needs its own `GRANT` and row level security in its migration.
