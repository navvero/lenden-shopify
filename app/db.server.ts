import { PrismaClient } from "@prisma/client";

const store = globalThis as typeof globalThis & { prisma?: PrismaClient };

// The database is the one in prisma/schema.prisma; only the tests point the client at their own.
const db =
  store.prisma ?? new PrismaClient(process.env.TEST_DATABASE_URL ? { datasourceUrl: process.env.TEST_DATABASE_URL } : undefined);

// The dev server reloads this module on every change; keep one client (and its connections).
if (process.env.NODE_ENV !== "production") store.prisma = db;

export default db;
