-- CreateTable
CREATE TABLE "LendenSettings" (
    "shop" TEXT NOT NULL PRIMARY KEY,
    "serverUrl" TEXT NOT NULL DEFAULT '',
    "apiKey" TEXT NOT NULL DEFAULT '',
    "webhookSecret" TEXT NOT NULL DEFAULT '',
    "methodName" TEXT NOT NULL DEFAULT '',
    "sendCustomer" BOOLEAN NOT NULL DEFAULT true,
    "linkSecret" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "LendenOrder" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "orderName" TEXT NOT NULL DEFAULT '',
    "currentPaymentId" TEXT NOT NULL DEFAULT '',
    "paymentIds" TEXT NOT NULL DEFAULT '[]',
    "paidPaymentId" TEXT,
    "done" TEXT NOT NULL DEFAULT '[]',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "OrderLock" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "token" TEXT NOT NULL,
    "lockedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "LendenOrder_shop_orderId_key" ON "LendenOrder"("shop", "orderId");

