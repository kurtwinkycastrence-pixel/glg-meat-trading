import mysql from "mysql2/promise";

export function createPool(env = process.env) {
    const port = Number(env.MYSQL_PORT || 3306);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error("MYSQL_PORT must be a valid TCP port.");
    }
    const connectionLimit = Number(env.MYSQL_CONNECTION_LIMIT || 10);
    if (!Number.isInteger(connectionLimit) || connectionLimit < 1) {
        throw new Error("MYSQL_CONNECTION_LIMIT must be a positive integer.");
    }

    return mysql.createPool({
        host: env.MYSQL_HOST || "127.0.0.1",
        port,
        user: env.MYSQL_USER || "root",
        password: env.MYSQL_PASSWORD || "",
        database: env.MYSQL_DATABASE || "glg_meat_trading",
        ...(String(env.MYSQL_SSL || "").toLowerCase() === "true" ? { ssl: {} } : {}),
        waitForConnections: true,
        connectionLimit,
        queueLimit: 0,
        timezone: "Z"
    });
}
