import { repairCrossPersonAlignment } from './lib/backfillMercatoManualRows.js';
const n = await repairCrossPersonAlignment({ dryRun: process.argv[2] !== 'apply' });
console.log('TOTAL', n);
process.exit(0);
