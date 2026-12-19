import type { Break, PeriodTiming } from '@/domain/models';
import type { GridColumn } from '@/domain/scheduler/grid-layout';

interface Props {
  columns: GridColumn[];
  /** Wall-clock times per teaching index (may be partial). */
  periodTimings?: PeriodTiming[];
  breaks: Break[];
}

/** Table header row for timetable grids: P-numbers plus wall-clock times, break names plus their times. */
export function TimetableGridHeader({ columns, periodTimings, breaks }: Props) {
  return (
    <tr>
      <th className="pb-2 pr-1 text-left text-[10px] font-semibold uppercase tracking-wider text-[#94a3b8]">Day</th>
      {columns.map((col, i) => {
        let title: string;
        let sub: string | null = null;
        if (col.kind === 'teaching') {
          title = `P${col.teachingIndex + 1}`;
          const t = periodTimings?.[col.teachingIndex];
          if (t?.start || t?.end) sub = [t?.start, t?.end].filter(Boolean).join(' – ');
        } else {
          title = col.name.slice(0, 1).toUpperCase();
          const b = breaks.find((x) => x.id === col.breakId);
          if (b?.startTime || b?.endTime) sub = [b?.startTime, b?.endTime].filter(Boolean).join(' – ');
        }
        return (
          <th
            key={i}
            title={col.kind === 'break' ? col.name : undefined}
            className={`pb-2 text-center text-[11px] font-semibold uppercase tracking-wider ${
              col.kind === 'break' ? 'text-[#a89f91]' : 'text-[#475569]'
            }`}
          >
            <span className="block">{col.kind === 'break' ? col.name.slice(0, 5) : title}</span>
            {sub && col.kind === 'teaching' && (
              <span className="block text-[9px] font-normal normal-case tracking-normal text-[#94a3b8]">
                {sub}
              </span>
            )}
          </th>
        );
      })}
    </tr>
  );
}
