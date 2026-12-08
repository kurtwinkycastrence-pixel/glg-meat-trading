import test from "node:test";
import assert from "node:assert/strict";
import { createMySQLSessionStore } from "./session-store.js";

test("persists sessions and removes expired or destroyed records", async t => {
    const records = new Map();
    const pool = {
        async execute(sql, values = []) {
            if (sql.startsWith("CREATE TABLE")) return [{}, []];
            if (sql.startsWith("INSERT INTO express_sessions")) {
                records.set(values[0], { expires_at: values[1], session_data: values[2] });
                return [{ affectedRows: 1 }, []];
            }
            if (sql.startsWith("SELECT session_data")) {
                const record = records.get(values[0]);
                return [record ? [record] : [], []];
            }
            if (sql.startsWith("UPDATE express_sessions")) {
                const record = records.get(values[1]);
                if (record) record.expires_at = values[0];
                return [{ affectedRows: record ? 1 : 0 }, []];
            }
            if (sql.startsWith("DELETE FROM express_sessions")) {
                records.delete(values[0]);
                return [{ affectedRows: 1 }, []];
            }
            throw new Error(`Unexpected SQL in test: ${sql}`);
        }
    };
    const store = createMySQLSessionStore(pool, 1);
    t.after(() => store.close());
    await store.onReady();

    const sessionData = {
        customerId: 7,
        cookie: { expires: new Date(Date.now() + 60_000) }
    };
    const set = (id, value) => new Promise((resolve, reject) => {
        store.set(id, value, error => error ? reject(error) : resolve());
    });
    const get = id => new Promise((resolve, reject) => {
        store.get(id, (error, value) => error ? reject(error) : resolve(value));
    });
    const destroy = id => new Promise((resolve, reject) => {
        store.destroy(id, error => error ? reject(error) : resolve());
    });

    await set("active", sessionData);
    assert.deepEqual(await get("active"), JSON.parse(JSON.stringify(sessionData)));

    await set("expired", {
        customerId: 8,
        cookie: { expires: new Date(Date.now() - 1_000) }
    });
    assert.equal(await get("expired"), null);
    assert.equal(records.has("expired"), false);

    await destroy("active");
    assert.equal(await get("active"), null);
});
