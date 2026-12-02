# Customer Accounts and Local MySQL

The storefront, customer accounts, and admin dashboard use a same-origin Node.js API backed by MySQL 8. Customer and admin accounts have separate sign-in pages and sessions.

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

4. In the project folder, copy `.env.example` to `.env`. Set `MYSQL_PASSWORD` to the password from step 3. Keep the `.env` file private.
5. Install the Node.js dependencies and initialize the schema/catalog:

   ```powershell
   npm install
   npm run db:setup
   ```

6. Start the app and open `http://127.0.0.1:3000/customer.html`:

   ```powershell
   npm start
   ```

Do not open `customer.html` directly as a file; it requires the local API.

## Admin sign-in

Set a unique `ADMIN_EMAIL` and an `ADMIN_PASSWORD` of at least 12 characters in `.env`, then run:

```powershell
npm run admin:create
```

Open `http://127.0.0.1:3000/admin.html` to sign in.

## Tests

`npm test` runs the application and validation tests without requiring MySQL. To run the database integration test, create a separate empty MySQL database and set `MYSQL_TEST_DATABASE` to its name before running `npm test`. Do not point integration tests at a database containing data you need to keep.

## Deploy on Vercel

The project includes a Vercel Express entry point. Its build initializes the database schema and copies the storefront files for Vercel's static asset hosting.

1. Connect the GitHub repository to Vercel and deploy it.
2. Add the MySQL connection values to the Vercel project's environment variables: `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_USER`, `MYSQL_PASSWORD`, and `MYSQL_DATABASE`. Set `MYSQL_SSL=true` for a TLS-required provider and `MYSQL_CONNECTION_LIMIT=1` for serverless connections.
3. Use a cloud MySQL-compatible database reachable from Vercel. A TiDB Cloud Starter Free instance is MySQL-compatible and throttles when its monthly quota is reached; a Scalable instance can incur charges. Free tiers do not guarantee uninterrupted availability.
4. To create the initial admin account, configure the same cloud database values in your private local `.env`, set `ADMIN_EMAIL` and `ADMIN_PASSWORD`, then run `npm run admin:create`.

The local MySQL database is not reachable by Vercel when `MYSQL_HOST` is `127.0.0.1` or `localhost`. Existing local customer accounts and orders are not copied automatically.

## Deploy the app for free on Render

GitHub Pages only hosts static files and cannot run the account API or database. The included `render.yaml` deploys the Node.js app to Render's Free web service and requires a separate reachable MySQL 8 server. Free Render services sleep after 15 minutes without traffic, may take about a minute to wake, and have monthly usage limits; this is not uninterrupted 24/7 hosting. The app's data remains in MySQL, not on Render's temporary filesystem.

Use the existing GitHub repository and provide `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_USER`, `MYSQL_PASSWORD`, `MYSQL_DATABASE`, and `MYSQL_SSL` as private Render environment values. A TiDB Cloud Starter Free instance is MySQL-compatible; select a Free instance, not a Scalable instance. A Free instance automatically throttles when its monthly quota is used, avoiding usage overage charges but temporarily making logins unavailable until quota resets. Check the provider's current limits before creating it. Set `MYSQL_SSL=true` if required by the provider. The app runs `npm run db:setup` before startup and checks database connectivity at `/api/health`.

To create the first admin account, configure those same database settings in a private local `.env`, add `ADMIN_EMAIL` and `ADMIN_PASSWORD` (at least 12 characters), and run `npm run admin:create` once. The account is stored in MySQL and is available to the deployed app. Customers can register from the deployed `/customer.html` page.

The Free web service and MySQL instance may sleep, be throttled, restart, or reach usage limits; login availability is not guaranteed. A local MySQL server (`127.0.0.1`/`localhost`) cannot be reached by Render. Use the deployed app URL instead of the GitHub Pages URL.

Do not add `.env` or passwords to this repository or paste credentials into chat. Configure deployment secrets through Render's private environment settings.
