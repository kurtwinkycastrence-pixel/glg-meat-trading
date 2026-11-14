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
3. Use a cloud MySQL-compatible database reachable from Vercel. TiDB Cloud Starter has a free allowance and is MySQL-compatible, but it scales down when idle and usage beyond its allowance can incur charges. A free tier does not guarantee uninterrupted 24/7 availability.
4. To create the initial admin account, configure the same cloud database values in your private local `.env`, set `ADMIN_EMAIL` and `ADMIN_PASSWORD`, then run `npm run admin:create`.

The local MySQL database is not reachable by Vercel when `MYSQL_HOST` is `127.0.0.1` or `localhost`. Existing local customer accounts and orders are not copied automatically.

## Deploy the live app on Render

GitHub Pages only hosts static files and cannot run the account API or database. The included `render.yaml` deploys the Node.js app but requires a separate reachable MySQL 8 server. Configure `MYSQL_HOST`, `MYSQL_USER`, `MYSQL_PASSWORD`, and `MYSQL_DATABASE` in Render to match your MySQL provider; the app runs `npm run db:setup` before startup. Use the deployed app URL instead of the GitHub Pages URL.

Do not add `.env` or passwords to this repository. Configure deployment secrets through the hosting provider's environment settings.
