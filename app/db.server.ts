import { PrismaClient } from "@prisma/client";

const store = globalThis as typeof globalThis & { prisma?: PrismaClient };

// DATABASE_URL overrides the database named in prisma/schema.prisma (the tests use their own).
const db =
  store.prisma ?? new PrismaClient(process.env.DATABASE_URL ? { datasourceUrl: process.env.DATABASE_URL } : undefined);

// The dev server reloads this module on every change; keep one client (and its connections).
if (process.env.NODE_ENV !== "production") store.prisma = db;

export default db;
