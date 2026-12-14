import prisma from './lib/prisma.js';
const rows = await prisma.sale.findMany({ where: { uploadedFile: { sourceSystem: { not: 'mercato' } }, saleDate: { gte: new Date('2026-12-01') } }, select: { rawData: true }, take: 4000, orderBy: { id: 'desc' } });
const c = new Map();
for (const r of rows) { let o = r.rawData; if (typeof o === 'string') try { o = JSON.parse(o) } catch { continue } if (!o) continue; for (const k of Object.keys(o)) c.set(JSON.stringify(k), (c.get(JSON.stringify(k))||0)+1); }
console.log(rows.length, [...c].sort((a,b)=>b[1]-a[1]));
process.exit(0);
