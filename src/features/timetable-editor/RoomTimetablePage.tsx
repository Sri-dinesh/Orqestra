import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Building2, DoorOpen } from 'lucide-react';
import { Badge, Button, Card, PageHeader, Select } from '@/components/ui/primitives';
import { selectTimetableForDepartment, useWorkspaceStore } from '@/state/stores/workspace-store';
import { buildGridLayout, getDepartmentBreaks } from '@/domain/scheduler/grid-layout';
import { TimetableGridHeader } from '@/components/ui/TimetableGridHeader';
import { DepartmentNav } from '@/components/ui/DepartmentNav';
import { DepartmentNotFound } from '@/components/ui/DepartmentNotFound';
import { TimetableSegmentedTabs } from './components/TimetableSegmentedTabs';

interface RoomCell {
  entryId: string;
  sectionId: string;
  sectionName: string;
  subjectCode: string;
  subjectName: string;
  facultyName: string;
  type: 'THEORY' | 'LAB' | 'ELECTIVE';
  durationPeriods: number;
  isStart: boolean;
}

const SECTION_TONES = [
  'bg-[#e8eeff] text-ink',
  'bg-[#ece6ff] text-ink',
  'bg-[#d8f0e2] text-ink',
  'bg-[#fdecd8] text-ink',
  'bg-[#fbdfe4] text-ink',
  'bg-[#dcf0f6] text-ink',
  'bg-[#ece8d8] text-ink',
  'bg-[#e2e2f8] text-ink',
  'bg-[#dce8dc] text-ink',
];

export function RoomTimetablePage() {
  const { departmentId } = useParams();
  const state = useWorkspaceStore();

  useEffect(() => {
    if (departmentId && state.activeDepartmentId !== departmentId) {
      state.setActiveDepartment(departmentId);
    }
  }, [departmentId, state.activeDepartmentId, state.setActiveDepartment]);

  const department = state.departments.find((d) => d.id === departmentId);
  const rooms = useMemo(
    () => state.rooms.filter((r) => !r.departmentId || r.departmentId === departmentId),
    [state.rooms, departmentId],
  );
  const sections = useMemo(
    () => state.sections.filter((s) => s.departmentId === departmentId),
    [state.sections, departmentId],
  );
  const subjects = useMemo(
    () => state.subjects.filter((s) => s.departmentId === departmentId),
    [state.subjects, departmentId],
  );
  const faculty = useMemo(
    () => state.faculty.filter((f) => f.departmentId === departmentId),
    [state.faculty, departmentId],
  );
  const timetable = useMemo(
    () => selectTimetableForDepartment(state, departmentId ?? null),
    [state, departmentId],
  );
  const breaks = useWorkspaceStore((s) => s.breaks);

  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(null);
  const [roomTypeFilter, setRoomTypeFilter] = useState<'ALL' | 'CLASSROOM' | 'LAB'>('ALL');

  const filteredRooms = useMemo(() => {
    if (roomTypeFilter === 'ALL') return rooms;
    return rooms.filter((r) =>
      roomTypeFilter === 'LAB' ? r.type === 'LAB' : r.type !== 'LAB',
    );
  }, [rooms, roomTypeFilter]);

  const activeRoomId =
    (selectedRoomId && filteredRooms.some((r) => r.id === selectedRoomId)
      ? selectedRoomId
      : filteredRooms[0]?.id) ?? null;
  const activeRoom = rooms.find((r) => r.id === activeRoomId) ?? null;

  const subjectById = useMemo(() => new Map(subjects.map((s) => [s.id, s])), [subjects]);
  const sectionById = useMemo(() => new Map(sections.map((s) => [s.id, s])), [sections]);
  const facultyById = useMemo(() => new Map(faculty.map((f) => [f.id, f])), [faculty]);

  const homeroomSections = useMemo(() => {
    if (!activeRoom) return [];
    return sections.filter(
      (s) => s.roomNo && (s.roomNo === activeRoom.code || s.roomNo === activeRoom.name),
    );
  }, [sections, activeRoom]);

  const layout = useMemo(() => {
    if (!department) return null;
    return buildGridLayout(department.periodsPerDay, getDepartmentBreaks(breaks, department.id));
  }, [department, breaks]);

  /**
   * Resolve all entries occupying `activeRoom`, indexed by `${dayIndex}:${gridIndex}`.
   * - Direct `e.roomId === activeRoom.id` matches labs, electives, free-class, and explicit rooms.
   * - Homeroom fallback: if `e.roomId` is unset on a non-lab, non-elective class, match via `section.roomNo`.
   */
  const roomSessionsBySlot = useMemo(() => {
    const map = new Map<string, RoomCell>();
    if (!timetable || !activeRoom) return map;

    const roomEntries = timetable.entries.filter((e) => {
      if (e.roomId === activeRoom.id) return true;
      if (e.roomId) return false;
      const sub = subjectById.get(e.subjectId);
      if (e.kind === 'ELECTIVE' || sub?.type === 'LAB') return false;
      const sec = sectionById.get(e.sectionId);
      return Boolean(
        sec?.roomNo && (sec.roomNo === activeRoom.code || sec.roomNo === activeRoom.name),
      );
    });

    for (const e of roomEntries) {
      const sub = subjectById.get(e.subjectId);
      const sec = sectionById.get(e.sectionId);
      const fac = facultyById.get(e.facultyId);
      const cellType: RoomCell['type'] =
        e.kind === 'ELECTIVE' ? 'ELECTIVE' : sub?.type === 'LAB' ? 'LAB' : 'THEORY';
      const base: Omit<RoomCell, 'isStart'> = {
        entryId: e.id,
        sectionId: e.sectionId,
        sectionName: sec?.name ?? 'Section',
        subjectCode: e.kind === 'FREE_CLASS' ? 'FREE' : (sub?.code ?? '?'),
        subjectName: e.kind === 'FREE_CLASS' ? 'Free / Self-Study' : (sub?.name ?? 'Unknown Subject'),
        facultyName: e.kind === 'FREE_CLASS' ? 'Self-study' : (fac?.name ?? 'Unknown Faculty'),
        type: cellType,
        durationPeriods: e.durationPeriods,
      };

      for (let offset = 0; offset < e.durationPeriods; offset++) {
        const slotKey = `${e.dayIndex}:${e.startPeriod + offset}`;
        map.set(slotKey, {
          ...base,
          isStart: offset === 0,
        });
      }
    }

    return map;
  }, [timetable, activeRoom, subjectById, sectionById, facultyById]);

  const utilizationStats = useMemo(() => {
    if (!department || !activeRoom || !layout) return null;
    const teachingCols = layout.columns
      .map((col, gridIndex) => ({ col, gridIndex }))
      .filter(({ col }) => col.kind === 'teaching');
    const totalWeeklySlots = department.workingDays.length * teachingCols.length;

    let occupiedCount = 0;
    const occupiedPerDay = department.workingDays.map(() => 0);

    department.workingDays.forEach((_, dIdx) => {
      for (const { gridIndex } of teachingCols) {
        if (roomSessionsBySlot.has(`${dIdx}:${gridIndex}`)) {
          occupiedCount++;
          occupiedPerDay[dIdx]++;
        }
      }
    });

    const occupancyRate =
      totalWeeklySlots > 0 ? Math.round((occupiedCount / totalWeeklySlots) * 100) : 0;
    const peakDayIdx = occupiedPerDay.indexOf(Math.max(...occupiedPerDay));
    const peakDay =
      occupiedCount > 0 ? (department.workingDays[peakDayIdx] ?? 'None') : 'None';

    return {
      totalWeeklySlots,
      occupiedCount,
      vacantCount: totalWeeklySlots - occupiedCount,
      occupancyRate,
      peakDay,
    };
  }, [department, activeRoom, layout, roomSessionsBySlot]);

  const sectionTone = (sectionId: string) => {
    const idx = sections.findIndex((s) => s.id === sectionId);
    return SECTION_TONES[(idx < 0 ? 0 : idx) % SECTION_TONES.length];
  };

  if (!department) {
    return <DepartmentNotFound requestedId={departmentId} targetPage="room-timetable" />;
  }

  return (
    <div className="space-y-6">
      <DepartmentNav />
      <PageHeader
        eyebrow="Facility schedule"
        title={`Room timetable — ${department.code}`}
        actions={
          <div className="flex flex-wrap items-center gap-2.5">
            {utilizationStats && (
              <Badge tone={utilizationStats.occupancyRate > 0 ? 'blue' : 'slate'}>
                {utilizationStats.occupiedCount}/{utilizationStats.totalWeeklySlots} periods ({utilizationStats.occupancyRate}%)
              </Badge>
            )}
            <TimetableSegmentedTabs departmentId={departmentId!} activeView="room" />
          </div>
        }
      />

      {!timetable ? (
        <Card>
          <p className="text-sm text-[#5b616b]">No timetable generated yet.</p>
          <Link to={`/departments/${departmentId}/generate`}>
            <Button size="sm" className="mt-3">Go to generation →</Button>
          </Link>
        </Card>
      ) : rooms.length === 0 ? (
        <Card>
          <p className="text-sm text-[#5b616b]">
            No rooms or labs configured for {department.code}. Add rooms in Department Setup to view room schedules.
          </p>
        </Card>
      ) : (
        <>
          {/* Room Selector Toolbar (mirrors Faculty Timetable) */}
          <div className="rounded-xl border border-[#e1e4e8] dark:border-[#2a2a2d] bg-white dark:bg-[#18181a] p-3 shadow-xs flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-xs font-medium text-[#5b616b] dark:text-[#8c9199]">
                <DoorOpen className="w-4 h-4 text-[#3b6fe0] dark:text-[#7aa2f7]" />
                <span className="font-semibold text-[#121417] dark:text-[#ececec]">Room:</span>
                <Select
                  value={activeRoomId ?? ''}
                  onChange={(e) => setSelectedRoomId(e.target.value)}
                  className="w-64 text-xs font-bold"
                  aria-label="Select room"
                >
                  {filteredRooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.code} — {r.name} ({r.type === 'LAB' ? 'Lab' : 'Room'} · {r.capacity} seats)
                    </option>
                  ))}
                </Select>
              </label>

              <div className="inline-flex items-center gap-1 rounded-md bg-[#eef0f2] dark:bg-[#111112] p-1">
                {(['ALL', 'CLASSROOM', 'LAB'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setRoomTypeFilter(t)}
                    className={`rounded px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                      roomTypeFilter === t
                        ? 'bg-white dark:bg-[#18181a] text-ink shadow-xs'
                        : 'text-[#5b616b] hover:text-ink'
                    }`}
                  >
                    {t === 'ALL' ? 'All' : t === 'CLASSROOM' ? 'Classrooms' : 'Labs'}
                  </button>
                ))}
              </div>
            </div>

            {activeRoom && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {homeroomSections.length > 0 && (
                  <Badge tone="green">
                    Homeroom: {homeroomSections.map((s) => s.name).join(', ')}
                  </Badge>
                )}
                <Badge tone="slate">
                  {activeRoom.type} · {activeRoom.capacity} seats
                </Badge>
                {utilizationStats && (
                  <span className="text-[11px] text-[#5b616b]">
                    {utilizationStats.vacantCount} free periods · Peak: <strong>{utilizationStats.peakDay}</strong>
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Weekly Schedule Grid */}
          {layout && activeRoom && (
            <Card
              title={`${activeRoom.code} — ${activeRoom.name}`}
              actions={
                <span className="flex items-center gap-1.5 text-xs text-[#5b616b]">
                  <Building2 className="w-3.5 h-3.5" />
                  {activeRoom.type} · {activeRoom.capacity} seats
                </span>
              }
            >
              <div className="overflow-x-auto pb-1">
                <table className="w-full min-w-[760px] table-fixed border-separate border-spacing-1 text-sm">
                  <thead>
                    <TimetableGridHeader
                      columns={layout.columns}
                      periodTimings={department.periodTimings}
                      breaks={breaks}
                    />
                  </thead>
                  <tbody>
                    {department.workingDays.map((day, dayIndex) => (
                      <tr key={day}>
                        <th
                          scope="row"
                          className="whitespace-nowrap rounded-lg bg-[#eef0f2] px-2.5 text-[11px] font-semibold text-[#121417]"
                        >
                          {day.slice(0, 3)}
                        </th>

                        {layout.columns.map((col, colIdx) => {
                          if (col.kind === 'break') {
                            return (
                              <td
                                key={colIdx}
                                className="rounded-lg bg-[#fdf6e9] p-1 align-middle ring-1 ring-inset ring-[#f0dfb8]"
                                title={col.name}
                              >
                                <span className="block rounded-md p-1.5 text-center text-[10px] font-semibold uppercase tracking-wide text-[#92690e]">
                                  🍽 {col.name}
                                </span>
                              </td>
                            );
                          }

                          const slotKey = `${dayIndex}:${colIdx}`;
                          const cell = roomSessionsBySlot.get(slotKey);

                          if (cell) {
                            return (
                              <td
                                key={colIdx}
                                className={`rounded-lg p-1.5 align-top ${sectionTone(cell.sectionId)}`}
                                title={`${cell.sectionName} · ${cell.subjectName} — ${cell.facultyName}`}
                              >
                                {cell.isStart ? (
                                  <div>
                                    <div className="flex items-center justify-between gap-1">
                                      <span className="min-w-0 truncate text-[11px] font-semibold text-ink">
                                        {cell.subjectCode}
                                      </span>
                                      <span className="shrink-0 rounded bg-white/75 px-1 py-0.5 text-[9px] font-bold text-ink">
                                        {cell.sectionName}
                                      </span>
                                    </div>
                                    <span className="block truncate text-[10px] text-[#5b616b]">
                                      {cell.facultyName}
                                    </span>
                                    {cell.type === 'LAB' && (
                                      <span className="block text-[9px] font-semibold text-[#5b3fb8]">
                                        LAB ({cell.durationPeriods}p)
                                      </span>
                                    )}
                                  </div>
                                ) : (
                                  <span className="block p-1 text-[10px] text-[#5b616b]">
                                    ↳ {cell.subjectCode}
                                  </span>
                                )}
                              </td>
                            );
                          }

                          return (
                            <td
                              key={colIdx}
                              className="h-12 rounded-lg bg-[#ffffff] p-1.5 text-center align-middle ring-1 ring-inset ring-[#e1e4e8]/60"
                            >
                              <span className="text-[10px] text-[#5b616b]/45">Vacant</span>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
