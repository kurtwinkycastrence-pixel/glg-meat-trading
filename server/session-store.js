import session from "express-session";

const tableName = "express_sessions";

export class MySQLSessionStore extends session.Store {
    constructor(pool, sessionHours) {
        super();
        this.pool = pool;
        this.maxAge = sessionHours * 60 * 60 * 1000;
        this.ready = pool.execute(
            `CREATE TABLE IF NOT EXISTS ${tableName} (
                session_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
                expires_at BIGINT UNSIGNED NOT NULL,
                session_data MEDIUMTEXT NOT NULL,
                INDEX express_sessions_expiration (expires_at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
        );
        this.cleanupTimer = setInterval(() => {
            this.pool.execute(
                `DELETE FROM ${tableName} WHERE expires_at <= ?`,
                [Date.now()]
            ).catch(error => {
                console.error("Could not remove expired MySQL sessions.", error);
            });
        }, 15 * 60 * 1000);
        this.cleanupTimer.unref();
    }

    get(sessionId, callback) {
        this.ready
            .then(async () => {
                const [rows] = await this.pool.execute(
                    `SELECT session_data, expires_at FROM ${tableName} WHERE session_id = ? LIMIT 1`,
                    [sessionId]
                );
                const row = rows[0];
                if (!row) return null;
                if (Number(row.expires_at) <= Date.now()) {
                    await this.pool.execute(
                        `DELETE FROM ${tableName} WHERE session_id = ?`,
                        [sessionId]
                    );
                    return null;
                }
                return JSON.parse(row.session_data);
            })
            .then(value => callback(null, value), callback);
    }

    set(sessionId, sessionData, callback) {
        this.ready
            .then(async () => {
                const expiresAt = sessionData.cookie?.expires
                    ? new Date(sessionData.cookie.expires).getTime()
                    : Date.now() + this.maxAge;
                if (!Number.isFinite(expiresAt)) {
                    throw new Error("Cannot persist a session with an invalid expiry.");
                }
                await this.pool.execute(
                    `INSERT INTO ${tableName} (session_id, expires_at, session_data) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE expires_at = VALUES(expires_at), session_data = VALUES(session_data)`,
                    [sessionId, expiresAt, JSON.stringify(sessionData)]
                );
            })
            .then(() => callback(), callback);
    }

    touch(sessionId, sessionData, callback) {
        this.ready
            .then(async () => {
                const expiresAt = sessionData.cookie?.expires
                    ? new Date(sessionData.cookie.expires).getTime()
                    : Date.now() + this.maxAge;
                if (!Number.isFinite(expiresAt)) {
                    throw new Error("Cannot update a session with an invalid expiry.");
                }
                await this.pool.execute(
                    `UPDATE ${tableName} SET expires_at = ? WHERE session_id = ?`,
                    [expiresAt, sessionId]
                );
            })
            .then(() => callback(), callback);
    }

    destroy(sessionId, callback) {
        this.ready
            .then(() => this.pool.execute(
                `DELETE FROM ${tableName} WHERE session_id = ?`,
                [sessionId]
            ))
            .then(() => callback(), callback);
    }

    close() {
        clearInterval(this.cleanupTimer);
        return this.ready;
    }

    onReady() {
        return this.ready;
    }
}

export function createMySQLSessionStore(pool, sessionHours) {
    return new MySQLSessionStore(pool, sessionHours);
}
