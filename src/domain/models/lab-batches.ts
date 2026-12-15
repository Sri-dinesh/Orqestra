import type { LabBatch } from './index';
import { generateId } from './ids';

/**
 * Parse the compact lab-batch text used by the workbook and the section
 * editor: `A1:30; A2:30`. Each entry is `name:studentCount`; separators may be
 * `;`, `,`, or newlines. A bare name keeps a zero head-count.
 */
export function parseLabBatchesText(text: string): Array<{ name: string; studentCount: number }> {
  return text
    .split(/[;\n,]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [rawName, rawCount] = part.split(':');
      const studentCount = Number.parseInt(rawCount ?? '', 10);
      return {
        name: (rawName ?? '').trim().toUpperCase(),
        studentCount: Number.isFinite(studentCount) ? Math.max(0, studentCount) : 0,
      };
    })
    .filter((batch) => batch.name.length > 0);
}

/** Parse and attach stable ids, ready to store on a section. */
export function createLabBatches(text: string): LabBatch[] {
  return parseLabBatchesText(text).map((batch) => ({ ...batch, id: generateId('batch') }));
}

/** Render lab batches back to the compact `A1:30; A2:30` form. */
export function formatLabBatchesText(batches: LabBatch[] | undefined): string {
  return (batches ?? []).map((batch) => `${batch.name}:${batch.studentCount}`).join('; ');
}
