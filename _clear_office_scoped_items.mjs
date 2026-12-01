// One-off backfill: office_manager/office_hr/office_employee no longer keep a
// manual item whitelist (UserItemAssignment). Empty list = every item of their
// office's companies, so new items reach them automatically (officeScope.js).
// Usage: node _clear_office_scoped_items.mjs        (dry run)
//        node _clear_office_scoped_items.mjs --apply
import { PrismaClient } from '@prisma/client';

const OFFICE_SCOPED_ROLES = ['office_manager', 'office_hr', 'office_employee'];
const apply = process.argv.includes('--apply');

const p = new PrismaClient();
try {
  const users = await p.user.findMany({
    where: { role: { in: OFFICE_SCOPED_ROLES } },
    select: { id: true, username: true, role: true, _count: { select: { itemAssignments: true } } },
  });
  const withRows = users.filter(u => u._count.itemAssignments > 0);
  console.log(`${users.length} office-scoped user(s); ${withRows.length} with a manual item list.`);
  for (const u of withRows) console.log(`  #${u.id} ${u.username} (${u.role}): ${u._count.itemAssignments} item(s)`);
  if (apply && withRows.length) {
    const r = await p.userItemAssignment.deleteMany({ where: { userId: { in: withRows.map(u => u.id) } } });
    console.log(`Deleted ${r.count} row(s).`);
  } else if (!apply) console.log('Dry run — pass --apply to clear.');
} finally {
  await p.$disconnect();
}
