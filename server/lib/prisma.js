/**
 * Prisma Client Singleton
 * Prevents multiple instances in development (hot-reload safe)
 */

import { PrismaClient } from '@prisma/client';
import { prismaDataVersionMiddleware } from './dataVersion.js';

const globalForPrisma = globalThis;

const prisma = globalForPrisma.prisma ?? new PrismaClient({
  log: process.env.NODE_ENV === 'development'
    ? ['query', 'warn', 'error']
    : ['error'],
});

// كل كتابة فعلية تزيد رقم نسخة البيانات فتُبطل مخابئ التقارير — lib/dataVersion.js.
// مرة واحدة لكل عميل (إعادة التحميل الساخن تعيد استعمال نفس العميل).
if (!prisma.__dataVersionHooked) {
  prisma.$use(prismaDataVersionMiddleware);
  prisma.__dataVersionHooked = true;
}

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}

export default prisma;
