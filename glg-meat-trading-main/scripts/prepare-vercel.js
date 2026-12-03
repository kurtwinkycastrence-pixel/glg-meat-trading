import { cp, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const publicDirectory = path.join(root, "public");

await mkdir(publicDirectory, { recursive: true });
for (const item of ["index.html", "customer.html", "admin-login.html", "assets", "css", "js"]) {
    await cp(path.join(root, item), path.join(publicDirectory, item), {
        recursive: true,
        force: true
    });
}
