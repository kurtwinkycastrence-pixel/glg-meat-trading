import { createApp } from "./server/app.js";
import { createPool } from "./server/database.js";

const pool = createPool({
    ...process.env,
    MYSQL_CONNECTION_LIMIT: process.env.MYSQL_CONNECTION_LIMIT || "1"
});
const app = createApp({ pool });

export default app;
