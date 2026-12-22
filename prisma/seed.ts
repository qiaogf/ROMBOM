import { PrismaClient } from "./generated/client";
import crypto from "crypto";

const prisma = new PrismaClient();

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  return crypto.scryptSync(password, salt, 64).toString("hex") + ":" + salt;
}

async function main() {
  console.log("🌱 Initializing seed data...");

  const adminEmail = "admin@b2b-store.com";
  const adminPassword = "Admin@12345";
  const adminHash = hashPassword(adminPassword);

  const admin = await prisma.adminUser.upsert({
    where: { email: adminEmail },
    update: {},
    create: {
      email: adminEmail,
      passwordHash: adminHash,
      name: "System Admin",
      role: "superadmin",
      isActive: true,
    },
  });
  console.log(`✅ Admin account: ${admin.email} (${admin.adminId})`);
  console.log(`   Password: ${adminPassword}`);

  const customerEmail = "customer@b2b-store.com";
  const customerPassword = "Customer@123";
  const customerHash = hashPassword(customerPassword);

  const customer = await prisma.customer.upsert({
    where: { email: customerEmail },
    update: {},
    create: {
      email: customerEmail,
      passwordHash: customerHash,
      companyName: "Global Trade Co.",
      contactName: "John Smith",
      phone: "+86-138-0000-0000",
      taxId: "TAX-1234567890",
      isActive: true,
    },
  });
  console.log(`✅ Customer account: ${customer.email} (${customer.customerId})`);
  console.log(`   Password: ${customerPassword}`);

  console.log("\n✅ Seed data initialization complete!");
  console.log("\n📋 Account info:");
  console.log("  Admin:    admin@b2b-store.com / Admin@12345");
  console.log("  Customer: customer@b2b-store.com / Customer@123");
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
