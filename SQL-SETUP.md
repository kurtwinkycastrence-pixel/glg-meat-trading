# Customer Accounts and Local MySQL

The storefront, customer accounts, and admin dashboard use a same-origin Node.js and Express API backed by MySQL 8. Customer and admin accounts have separate sign-in pages and persistent Express sessions stored in MySQL. Passwords are hashed with bcrypt; session cookies are signed with `SESSION_SECRET`. The app creates its session table automatically. Existing account and order records remain in MySQL; after switching session storage, customers and admins must sign in again.

## Requirements

- Node.js 22.5 or newer
- MySQL Community Server 8, running on this computer

Existing data from the previous embedded PostgreSQL database is not imported automatically. Back it up before switching if you need to keep it.

## Install and configure MySQL on Windows

1. Install MySQL Community Server 8 using the official MySQL Installer for Windows. Start the **MySQL80** service from Windows Services if it is not already running.
2. Open MySQL Command Line Client or MySQL Workbench and connect as an administrator.
3. Create a database and an app user. Replace the example password with a unique password:

   ```sql
   CREATE DATABASE glg_meat_trading CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
   CREATE USER 'glg_app'@'127.0.0.1' IDENTIFIED BY 'replace_with_a_unique_password';
   GRANT ALL PRIVILEGES ON glg_meat_trading.* TO 'glg_app'@'127.0.0.1';
   ```

4. In the project folder, copy `.env.example` to `.env`. Set `MYSQL_PASSWORD` to the password from step 3. Generate a unique session secret and set `SESSION_SECRET` in `.env`:

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
   ```

   Keep the `.env` file private.
5. Install the Node.js dependencies and initialize the schema/catalog:

   ```powershell
   npm install
   npm run db:setup
   ```

6. Start the app, then open the URL printed in the terminal with `/customer.html` added:

   ```powershell
   npm start
   ```

Do not open `customer.html` directly as a file; it requires the local API.

## Admin sign-in

Set a unique `ADMIN_EMAIL` and an `ADMIN_PASSWORD` of at least 12 characters in `.env`, then run:

```powershell
npm run admin:create
```

Open the URL printed in the terminal with `/admin-login.html` added to sign in. The dashboard at `/admin.html` requires an authorized admin session.

Administrators can create staff accounts with payment-verifier, preparation-staff, or fulfillment-staff access from **User Management**. Existing admin accounts retain administrator access. The app applies additive schema migrations at startup; back up the database before deploying schema changes.

## Tests

`npm test` runs the application and validation tests without requiring MySQL. To run the database integration test, create a separate empty MySQL database and set `MYSQL_TEST_DATABASE` to its name before running `npm test`. Do not point integration tests at a database containing data you need to keep.

## Publish on Vercel

The Vercel build deploys the Express API in Singapore (`sin1`) and puts customer-facing static pages and assets on Vercel's CDN. The admin dashboard is deliberately kept out of the public static directory so its Express authentication check remains active.

1. Create a free TiDB Cloud Starter instance using MySQL compatibility. Choose Singapore if offered to keep database requests close to the Vercel function. Starter is free within its current quota; check [TiDB's current plan limits](https://docs.pingcap.com/tidbcloud/select-cluster-tier/) before launch.
2. In Vercel, import the GitHub repository and name the project `glg-meat-trading`. If that name is available, customers can use `https://glg-meat-trading.vercel.app`; otherwise use the free `.vercel.app` URL assigned by Vercel. The included `vercel.json` runs the database setup during builds and deploys the function in Singapore.
3. Add these values in **Vercel → Project Settings → Environment Variables** for Production (and Preview if needed): `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_USER`, `MYSQL_PASSWORD`, `MYSQL_DATABASE`, `MYSQL_SSL=true`, `MYSQL_CONNECTION_LIMIT=1`, and a unique `SESSION_SECRET` generated with the Node.js command above. TiDB Starter requires TLS and uses port `4000`; its generated database username includes an instance-specific prefix. Do not paste credentials into chat or commit them.
4. Deploy. The build initializes the MySQL schema/catalog. Then create the first admin account by setting the same TiDB connection values in a private local `.env`, setting `ADMIN_EMAIL` and `ADMIN_PASSWORD` (at least 12 characters), and running `npm run admin:create`.
5. Share the Vercel `.vercel.app` URL with customers. They can open the storefront and register accounts there. The admin dashboard remains protected behind admin sign-in.

The local MySQL database is not reachable by Vercel when `MYSQL_HOST` is `127.0.0.1` or `localhost`. Existing local customer accounts and orders are not copied automatically. Vercel's CDN serves static pages close to customers, while API/database requests run in Singapore. Free database quotas can throttle or reject connections when exhausted, so uninterrupted availability is not guaranteed.

## Deploy the app for free on Render

GitHub Pages only hosts static files and cannot run the account API or database. The included `render.yaml` deploys the Node.js app to Render's Free web service and requires a separate reachable MySQL 8 server. Free Render services sleep after 15 minutes without traffic, may take about a minute to wake, and have monthly usage limits; this is not uninterrupted 24/7 hosting. The app's data remains in MySQL, not on Render's temporary filesystem.

Use the existing GitHub repository and provide `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_USER`, `MYSQL_PASSWORD`, `MYSQL_DATABASE`, `MYSQL_SSL`, and a generated `SESSION_SECRET` as private Render environment values. A TiDB Cloud Starter Free instance is MySQL-compatible; select a Free instance, not a Scalable instance. A Free instance automatically throttles when its monthly quota is used, avoiding usage overage charges but temporarily making logins unavailable until quota resets. Check the provider's current limits before creating it. Set `MYSQL_SSL=true` if required by the provider. The app runs `npm run db:setup` before startup, creates the MySQL-backed session table automatically, and checks database connectivity at `/api/health`.

To create the first admin account, configure those same database settings in a private local `.env`, add `ADMIN_EMAIL` and `ADMIN_PASSWORD` (at least 12 characters), and run `npm run admin:create` once. The account is stored in MySQL and is available to the deployed app. Customers can register from the deployed `/customer.html` page.

The Free web service and MySQL instance may sleep, be throttled, restart, or reach usage limits; login availability is not guaranteed. A local MySQL server (`127.0.0.1`/`localhost`) cannot be reached by Render. Use the deployed app URL instead of the GitHub Pages URL.

## Private payment-proof storage

Payment proof files are optional and stored in a private Cloudflare R2 bucket; they are not saved to the app's local filesystem or exposed through a public bucket URL. Create an R2 API token scoped to the proof bucket and configure `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and `R2_BUCKET_NAME` as private environment values in the local `.env`, Render, or Vercel project. Do not commit the token or paste it into chat. The admin proof link is generated on demand and expires after two minutes. Customers can still submit a transaction reference without a file; uploads are unavailable until R2 is configured.

Unpaid tracked-stock reservations expire after 24 hours by default. Set `INVENTORY_RESERVATION_HOURS` to a whole number from 1 to 720 to change the reservation window in local or Render environment settings. Submitting payment details pauses the expiry until an administrator verifies or rejects the payment.

Do not add `.env` or passwords to this repository or paste credentials into chat. Configure deployment secrets through Render's private environment settings.
