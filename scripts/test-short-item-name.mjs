import assert from 'node:assert/strict';
import { dosesByBrand, shortItemName } from '../server/lib/shortItemName.js';

const catalog = ['AMOKLAVIN BID 1000MG 10TAB', 'AMOKLAVIN BID 625 500 125MG 10CAP', 'AMOKLAVIN BID 457MG SYRUP', 'Potafast 50 mg', 'POTAFAST SACHETS 30', 'AIRTIDE 100 50MCG', 'AIRTIDE 250'];
const doses = dosesByBrand(catalog);
for (const [name, want] of [
  ['AMOKLAVIN BID 1000MG 10TAB', 'amoklavin 1000'],
  ['Amoklavin 1G', 'amoklavin 1000'],
  ['AMOKLAVIN BID 625 500 125MG 10CAP', 'amoklavin 625'],
  ['AMOKLAVIN BID 457MG SYRUP', 'amoklavin 457 syrup'],
  ['AMOKLAVIN BID 400/57MG SUSP', 'amoklavin 400/57 susp'],
  ['Amoklavin 1.2g I.V', 'amoklavin 1200 iv'],
  ['Potafast 50 mg', 'potafast'],
  ['POTAFAST SACHETS 30', 'potafast'],
  ['AIRTIDE 100 50MCG', 'airtide 100'],
  ['Zinc 20', 'zinc 20'],
  ['Vitamin C Forte', 'vitamin c forte'],
  ['D late 30 mg', 'd late'],
  ['DAYTRIX (CEFTRIAXONE) 1G IV', 'daytrix iv'],
  ['بوتافاست', 'بوتافاست'],
  ['500', '500'],
]) assert.equal(shortItemName(name, doses), want, name);
console.log('OK');
process.exit(0);
