/** "M" / "F" from whatever the record holds ("Male", "female", "M", …).
 *  Anything that is neither keeps its own first letter, so a record that says
 *  "Other" prints "O" rather than being dropped. */
export function sexLetter(gender?: string | null): string {
  const s = (gender ?? '').trim();
  if (!s) return '';
  const c = s[0].toUpperCase();
  return c === 'M' ? 'M' : c === 'F' ? 'F' : c;
}

/** "55 Y / M" — the age and sex half of a sample label's patient line.
 *
 *  The name is deliberately NOT part of this string. On the label the two are
 *  printed as separate pieces so that a name too long to share the line pushes
 *  the age and sex onto the next one whole, instead of the line breaking in the
 *  middle of "55 Y / M". Same arrangement as the web label, so both print alike.
 *
 *  Either half is left out when it is missing: a patient with no age on record
 *  prints "M" rather than an empty slot. */
export function ageSexText(age?: number | string | null,
                           gender?: string | null,
                           unit?: string | null): string {
  const a = age !== null && age !== undefined && String(age).trim() !== ''
    ? `${age} ${ageUnitLetter(unit)}` : '';
  return [a, sexLetter(gender)].filter(Boolean).join(' / ');
}

/** What the number in `age` counts. Anything unset reads as years, which is
 *  what every patient recorded before the unit existed meant. */
export function ageUnitLetter(unit?: string | null): 'Y' | 'M' | 'D' {
  const u = (unit ?? '').trim().slice(0, 1).toUpperCase();
  return u === 'M' ? 'M' : u === 'D' ? 'D' : 'Y';
}

/** The three choices on the registration form. */
export const AGE_UNITS: Array<{ key: 'Y' | 'M' | 'D'; label: string }> = [
  { key: 'Y', label: 'Years' }, { key: 'M', label: 'Months' }, { key: 'D', label: 'Days' },
];

/** '20 days' / '6 months' / '22 years' — the wording the report uses. */
export function ageText(age?: number | string | null, unit?: string | null): string {
  if (age === null || age === undefined || String(age).trim() === '') return '\u2014';
  const word = { Y: 'year', M: 'month', D: 'day' }[ageUnitLetter(unit)];
  return `${age} ${word}${Number(age) === 1 ? '' : 's'}`;
}
