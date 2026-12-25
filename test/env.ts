// Loaded first by the tests that need the server modules: a throwaway database with the app's
// migrations applied by Prisma, and fake app settings.
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const dir = mkdtempSync(join(tmpdir(), "lenden-shopify-test-"));
const url = `file:${join(dir, "test.sqlite")}`;
const schema = readFileSync(join(root, "prisma", "schema.prisma"), "utf8");
const testSchema = schema.replace(/url\s*=\s*"file:[^"]*"/, `url = "${url}"`);
if (testSchema === schema) throw new Error("test/env.ts: could not point the schema at the test database.");
writeFileSync(join(dir, "schema.prisma"), testSchema);
cpSync(join(root, "prisma", "migrations"), join(dir, "migrations"), { recursive: true });
execFileSync(join(root, "node_modules", ".bin", "prisma"), ["migrate", "deploy", "--schema", join(dir, "schema.prisma")], {
  stdio: "ignore",
});

process.env.TEST_DATABASE_URL = url;
process.env.NODE_ENV = "test";
process.env.SHOPIFY_API_KEY = "test-api-key";
process.env.SHOPIFY_API_SECRET = "test-api-secret";
process.env.SHOPIFY_APP_URL = "https://app.example.com";
process.env.SCOPES = "read_orders,write_orders";
