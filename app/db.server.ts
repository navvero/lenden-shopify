import { PrismaClient } from "@prisma/client";

declare global {
  // eslint-disable-next-line no-var
  var prismaGlobal: PrismaClient;
}

// DATABASE_URL overrides the database named in prisma/schema.prisma (the tests use their own).
const create = () =>
  new PrismaClient(process.env.DATABASE_URL ? { datasourceUrl: process.env.DATABASE_URL } : undefined);

if (process.env.NODE_ENV !== "production") {
  if (!global.prismaGlobal) {
    global.prismaGlobal = create();
  }
}

const prisma = global.prismaGlobal ?? create();

export default prisma;
