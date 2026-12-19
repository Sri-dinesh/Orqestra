import type { CSSProperties, ReactNode } from 'react';
import type { Break, PeriodTiming } from '@/domain/models';
import type { GridColumn } from '@/domain/scheduler/grid-layout';
import { TimetableGridHeader } from './TimetableGridHeader';

export type SessionVisualKind =
  | 'THEORY'
  | 'LAB'
  | 'ELECTIVE'
  | 'CDC'
  | 'FREE_CLASS'
  | 'CONFLICT'
  | 'EMPTY';

export const SESSION_CARD_STYLES: Record<SessionVisualKind, CSSProperties> = {
  THEORY: { backgroundColor: '#eef3ff', border: '1px solid #c7d7fe', borderLeft: '4px solid #3b6fe0' },
  LAB: { backgroundColor: '#f1ecff', border: '1px solid #d8ccff', borderLeft: '4px solid #7c3aed' },
  ELECTIVE: { backgroundColor: '#e6f7f3', border: '1px solid #b2e5d9', borderLeft: '4px solid #0d9488' },
  CDC: { backgroundColor: '#fef6e7', border: '1px solid #f6d9a0', borderLeft: '4px solid #d97706' },
  FREE_CLASS: { backgroundColor: '#ecfdf5', border: '1px solid #a7f3d0', borderLeft: '4px solid #059669' },
  CONFLICT: { backgroundColor: '#feecee', border: '1px solid #f5c2c7', borderLeft: '4px solid #dc2626' },
  EMPTY: { backgroundColor: '#ffffff', border: '1px dashed #cbd5e1' },
};

export const BREAK_CELL_STYLE: CSSProperties = {
  backgroundColor: '#fcf3e1',
  border: '1px solid #ebd2a0',
};

export const SESSION_TAG_STYLES: Partial<Record<SessionVisualKind, { label: string; style: CSSProperties }>> = {
  LAB: { label: 'LAB · 2p', style: { backgroundColor: '#e4daff', color: '#5b21b6' } },
  CDC: { label: 'CDC', style: { backgroundColor: '#fde8bd', color: '#92400e' } },
  ELECTIVE: { label: 'Elective', style: { backgroundColor: '#c3efe4', color: '#0f766e' } },
  FREE_CLASS: { label: 'Free', style: { backgroundColor: '#d1fae5', color: '#065f46' } },
};

interface TimetableGridShellProps {
  workingDays: string[];
  columns: GridColumn[];
  periodTimings?: PeriodTiming[];
  breaks: Break[];
  minWidthClass?: string;
  renderTeachingCell: (dayIndex: number, col: Extract<GridColumn, { kind: 'teaching' }>, colIdx: number) => ReactNode;
}

/**
 * Shared weekly timetable grid shell used across Section, Faculty, Room, and Master views.
 * Enforces consistent proportional column widths (<colgroup>), upright break dividers,
 * and unified day row headers.
 */
export function TimetableGridShell({
  workingDays,
  columns,
  periodTimings,
  breaks,
  minWidthClass = 'min-w-[820px]',
  renderTeachingCell,
}: TimetableGridShellProps) {
  return (
    <div className="overflow-x-auto pb-1">
      <table className={`w-full ${minWidthClass} table-fixed border-separate border-spacing-1.5 text-sm`}>
        <colgroup>
          <col className="w-14" />
          {columns.map((col, i) => (
            <col key={i} className={col.kind === 'break' ? 'w-14' : undefined} />
          ))}
        </colgroup>
        <thead>
          <TimetableGridHeader
            columns={columns}
            periodTimings={periodTimings}
            breaks={breaks}
          />
        </thead>
        <tbody>
          {workingDays.map((day, dayIndex) => (
            <tr key={day}>
              <th
                scope="row"
                className="whitespace-nowrap rounded-lg bg-[#f8fafc] px-2 text-center text-[11px] font-bold uppercase tracking-wider text-[#475569]"
              >
                {day.slice(0, 3)}
              </th>
              {columns.map((col, colIdx) => {
                if (col.kind === 'break') {
                  return (
                    <td
                      key={colIdx}
                      className="rounded-lg p-1 align-middle text-center"
                      style={BREAK_CELL_STYLE}
                      title={col.name}
                    >
                      <span
                        className="block select-none text-[10px] font-bold uppercase tracking-wider"
                        style={{ color: '#92600e' }}
                        aria-label={`${col.name} — ${day}`}
                      >
                        {col.name}
                      </span>
                    </td>
                  );
                }
                return renderTeachingCell(dayIndex, col, colIdx);
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Shared compact legend matching SESSION_CARD_STYLES. */
export function TimetableLegend({ showSelected = false }: { showSelected?: boolean }) {
  return (
    <ul
      className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1.5 border-t border-[#e2e8f0] pt-3 text-[11px] text-[#475569]"
      aria-label="Grid legend"
    >
      <li className="flex items-center gap-1.5">
        <span className="h-3.5 w-4 rounded-sm" style={SESSION_CARD_STYLES.THEORY} aria-hidden="true" />
        Theory
      </li>
      <li className="flex items-center gap-1.5">
        <span className="h-3.5 w-4 rounded-sm" style={SESSION_CARD_STYLES.LAB} aria-hidden="true" />
        Lab (2p)
      </li>
      <li className="flex items-center gap-1.5">
        <span className="h-3.5 w-4 rounded-sm" style={SESSION_CARD_STYLES.ELECTIVE} aria-hidden="true" />
        Elective
      </li>
      <li className="flex items-center gap-1.5">
        <span className="h-3.5 w-4 rounded-sm" style={SESSION_CARD_STYLES.CDC} aria-hidden="true" />
        CDC
      </li>
      <li className="flex items-center gap-1.5">
        <span className="h-3.5 w-4 rounded-sm" style={BREAK_CELL_STYLE} aria-hidden="true" />
        Break
      </li>
      <li className="flex items-center gap-1.5">
        <span className="h-3.5 w-4 rounded-sm" style={SESSION_CARD_STYLES.EMPTY} aria-hidden="true" />
        Free / Vacant
      </li>
      {showSelected && (
        <li className="flex items-center gap-1.5">
          <span
            className="h-3.5 w-4 rounded-sm"
            style={{ backgroundColor: '#eef3ff', border: '2px solid #3b6fe0' }}
            aria-hidden="true"
          />
          Selected
        </li>
      )}
    </ul>
  );
}
