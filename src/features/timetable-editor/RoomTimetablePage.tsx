import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Building2, ArrowRight } from 'lucide-react';
import { Badge, Button, Card, PageHeader } from '@/components/ui/primitives';
import { selectTimetableForDepartment, useWorkspaceStore } from '@/state/stores/workspace-store';
import { buildGridLayout, getDepartmentBreaks } from '@/domain/scheduler/grid-layout';
import { TimetableGridHeader } from '@/components/ui/TimetableGridHeader';
import { DepartmentNav } from '@/components/ui/DepartmentNav';
import { DepartmentNotFound } from '@/components/ui/DepartmentNotFound';
import { TimetableSegmentedTabs } from './components/TimetableSegmentedTabs';
import { ExportDropdown } from './components/ExportDropdown';

interface RoomCell {
  entryId: string;
  sectionId: string;
  sectionName: string;
  subjectCode: string;
  subjectName: string;
  facultyName: string;
  facultyCode?: string;
  type: 'THEORY' | 'LAB' | 'ELECTIVE';
  durationPeriods: number;
  isStart: boolean;
}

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
    () => state.rooms.filter((r) => r.departmentId === departmentId),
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
  const [searchTerm, setSearchTerm] = useState('');

  const activeRoomId = selectedRoomId ?? rooms[0]?.id ?? null;
  const activeRoom = rooms.find((r) => r.id === activeRoomId);

  const subjectById = useMemo(() => new Map(subjects.map((s) => [s.id, s])), [subjects]);
  const sectionById = useMemo(() => new Map(sections.map((s) => [s.id, s])), [sections]);
  const facultyById = useMemo(() => new Map(faculty.map((f) => [f.id, f])), [faculty]);

  // Build grid layout including break columns
  const layout = useMemo(() => {
    if (!department) return null;
    return buildGridLayout(department.periodsPerDay, getDepartmentBreaks(breaks, department.id));
  }, [department, breaks]);

  /**
   * Filter and map entries that belong to the active room.
   * If entries have explicit `roomId === activeRoomId`, we match directly.
   * If a section has `defaultRoomId` or room matches section's `roomNo`, we associate accordingly.
   */
  const roomSessionsBySlot = useMemo(() => {
    const map = new Map<string, RoomCell>();
    if (!timetable || !activeRoom) return map;

    const roomEntries = timetable.entries.filter((e) => {
      if (e.roomId === activeRoom.id) return true;
      // Also match if room code or name matches section roomNo
      const sec = sectionById.get(e.sectionId);
      if (!e.roomId && sec?.roomNo && (sec.roomNo === activeRoom.code || sec.roomNo === activeRoom.name)) {
        return true;
      }
      return false;
    });

    for (const e of roomEntries) {
      const sub = subjectById.get(e.subjectId);
      const sec = sectionById.get(e.sectionId);
      const fac = facultyById.get(e.facultyId);
      const base: Omit<RoomCell, 'isStart'> = {
        entryId: e.id,
        sectionId: e.sectionId,
        sectionName: sec?.name ?? 'Section',
        subjectCode: sub?.code ?? '?',
        subjectName: sub?.name ?? 'Unknown Subject',
        facultyName: fac?.name ?? 'Unknown Faculty',
        facultyCode: fac?.facultyCode,
        type: sub?.type === 'LAB' ? 'LAB' : 'THEORY',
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

  /**
   * Room Utilization Analytics
   */
  const utilizationStats = useMemo(() => {
    if (!department || !activeRoom) return null;
    const totalWeeklySlots = department.workingDays.length * department.periodsPerDay;

    let occupiedCount = 0;
    const occupiedPerDay = department.workingDays.map(() => 0);
    const continuousFreeWindows: { day: string; startPeriod: number; duration: number }[] = [];

    department.workingDays.forEach((day, dIdx) => {
      let currentStreak = 0;
      let streakStart = 0;

      for (let pIdx = 0; pIdx < department.periodsPerDay; pIdx++) {
        const isOccupied = roomSessionsBySlot.has(`${dIdx}:${pIdx}`);
        if (isOccupied) {
          occupiedCount++;
          occupiedPerDay[dIdx]++;
          if (currentStreak >= 2) {
            continuousFreeWindows.push({ day, startPeriod: streakStart, duration: currentStreak });
          }
          currentStreak = 0;
        } else {
          if (currentStreak === 0) streakStart = pIdx;
          currentStreak++;
        }
      }
      if (currentStreak >= 2) {
        continuousFreeWindows.push({ day, startPeriod: streakStart, duration: currentStreak });
      }
    });

    const occupancyRate = totalWeeklySlots > 0 ? Math.round((occupiedCount / totalWeeklySlots) * 100) : 0;
    const peakDayIdx = occupiedPerDay.indexOf(Math.max(...occupiedPerDay));
    const peakDay = department.workingDays[peakDayIdx] ?? 'None';

    return {
      totalWeeklySlots,
      occupiedCount,
      vacantCount: totalWeeklySlots - occupiedCount,
      occupancyRate,
      peakDay,
      continuousFreeWindows: continuousFreeWindows.slice(0, 5),
    };
  }, [department, activeRoom, roomSessionsBySlot]);

  if (!department || !departmentId) {
    return <DepartmentNotFound requestedId={departmentId} targetPage="timetable" />;
  }

  const filteredRooms = rooms.filter(
    (r) =>
      r.code.toLowerCase().includes(searchTerm.toLowerCase()) ||
      r.name.toLowerCase().includes(searchTerm.toLowerCase()),
  );

  return (
    <div className="space-y-6">
      <DepartmentNav />

      {/* Top Header */}
      <PageHeader
        eyebrow="Room & Laboratory Workstation"
        title="Room Timetable & Utilization"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <TimetableSegmentedTabs departmentId={departmentId} activeView="room" />
            <ExportDropdown onPrint={() => window.print()} />
          </div>
        }
      />

      {rooms.length === 0 ? (
        <Card>
          <div className="p-8 text-center space-y-4">
            <Building2 className="w-12 h-12 mx-auto text-[#5b616b] opacity-60" />
            <div>
              <h3 className="text-base font-bold text-[#121417] dark:text-[#ececec]">
                No Rooms or Laboratories Configured
              </h3>
              <p className="text-xs text-[#5b616b] dark:text-[#8c9199] max-w-md mx-auto mt-1">
                Add lecture halls, smart classrooms, and specialized laboratories to track room occupancy and schedule conflicts.
              </p>
            </div>
            <Link to={`/departments/${departmentId}/rooms`}>
              <Button className="inline-flex items-center gap-1.5">
                <span>Configure Rooms</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Button>
            </Link>
          </div>
        </Card>
      ) : (
        <>
          {/* Room Selector & Quick Stats Bar */}
          <div className="grid gap-4 lg:grid-cols-4">
            {/* Room Selector Card */}
            <div className="lg:col-span-1 rounded-xl border border-[#e1e4e8] dark:border-[#2a2a2d] bg-white dark:bg-[#18181a] p-4 space-y-3 shadow-xs">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-[#5b616b] dark:text-[#8c9199]">
                  Select Room ({rooms.length})
                </span>
                {activeRoom && (
                  <Badge tone={activeRoom.type === 'LAB' ? 'blue' : 'slate'}>
                    {activeRoom.type}
                  </Badge>
                )}
              </div>

              <input
                type="text"
                placeholder="Search rooms..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs rounded-md border border-[#e1e4e8] dark:border-[#2a2a2d] bg-[#fafbfc] dark:bg-[#111112] text-[#121417] dark:text-[#ececec] focus:outline-none focus:ring-1 focus:ring-[#3b6fe0]"
              />

              <div className="space-y-1 max-h-56 overflow-y-auto [scrollbar-width:thin]">
                {filteredRooms.map((room) => {
                  const isSelected = room.id === activeRoomId;
                  return (
                    <button
                      key={room.id}
                      type="button"
                      onClick={() => setSelectedRoomId(room.id)}
                      className={`w-full flex items-center justify-between p-2 rounded-lg text-left text-xs transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-[#e8effc] dark:bg-[#18233a] text-[#3b6fe0] dark:text-[#7aa2f7] font-bold border border-blue-200/60 dark:border-blue-900/60'
                          : 'text-[#121417] dark:text-[#ececec] hover:bg-[#f6f7f8] dark:hover:bg-[#232326]'
                      }`}
                    >
                      <div className="truncate">
                        <span className="font-mono block truncate">{room.code}</span>
                        <span className="text-[11px] font-normal text-[#5b616b] dark:text-[#8c9199] truncate block">
                          {room.name}
                        </span>
                      </div>
                      <span className="text-[10px] text-[#5b616b] shrink-0 ml-1">
                        {room.capacity} seats
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Utilization Intelligence Metrics */}
            <div className="lg:col-span-3 grid gap-3 sm:grid-cols-3">
              <div className="rounded-xl border border-[#e1e4e8] dark:border-[#2a2a2d] bg-white dark:bg-[#18181a] p-4 flex flex-col justify-between shadow-xs">
                <span className="text-xs font-semibold text-[#5b616b] dark:text-[#8c9199]">
                  Weekly Utilization
                </span>
                <div>
                  <div className="flex items-baseline gap-2">
                    <span className="text-2xl font-bold text-[#121417] dark:text-[#ececec]">
                      {utilizationStats?.occupancyRate ?? 0}%
                    </span>
                    <span className="text-xs text-[#5b616b]">
                      ({utilizationStats?.occupiedCount ?? 0}/{utilizationStats?.totalWeeklySlots ?? 0} periods)
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-[#eef0f2] dark:bg-[#232326] mt-2 overflow-hidden">
                    <div
                      className="h-full bg-[#3b6fe0] dark:bg-[#7aa2f7] rounded-full"
                      style={{ width: `${utilizationStats?.occupancyRate ?? 0}%` }}
                    />
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-[#e1e4e8] dark:border-[#2a2a2d] bg-white dark:bg-[#18181a] p-4 flex flex-col justify-between shadow-xs">
                <span className="text-xs font-semibold text-[#5b616b] dark:text-[#8c9199]">
                  Available / Free Capacity
                </span>
                <div>
                  <span className="text-2xl font-bold text-emerald-600 dark:text-emerald-400">
                    {utilizationStats?.vacantCount ?? 0}
                  </span>
                  <span className="text-xs text-[#5b616b] ml-1.5">periods open this week</span>
                  <p className="text-[11px] text-[#5b616b] mt-1">
                    Peak load day: <strong>{utilizationStats?.peakDay}</strong>
                  </p>
                </div>
              </div>

              <div className="rounded-xl border border-[#e1e4e8] dark:border-[#2a2a2d] bg-white dark:bg-[#18181a] p-4 flex flex-col justify-between shadow-xs">
                <span className="text-xs font-semibold text-[#5b616b] dark:text-[#8c9199]">
                  Continuous Free Windows
                </span>
                <div className="space-y-1">
                  {utilizationStats && utilizationStats.continuousFreeWindows.length > 0 ? (
                    utilizationStats.continuousFreeWindows.slice(0, 2).map((w, i) => (
                      <div key={i} className="text-[11px] text-[#121417] dark:text-[#ececec] flex items-center gap-1.5">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                        <span>
                          {w.day.slice(0, 3)}: Periods {w.startPeriod + 1}–{w.startPeriod + w.duration} ({w.duration}h)
                        </span>
                      </div>
                    ))
                  ) : (
                    <span className="text-xs text-[#5b616b]">Fully scheduled across days</span>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Weekly Schedule Grid */}
          {layout && activeRoom && (
            <div className="rounded-xl border border-[#e1e4e8] dark:border-[#2a2a2d] bg-white dark:bg-[#18181a] p-4 shadow-xs space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e1e4e8] dark:border-[#2a2a2d] pb-3">
                <div className="flex items-center gap-2">
                  <Building2 className="w-4 h-4 text-[#3b6fe0] dark:text-[#7aa2f7]" />
                  <h3 className="text-sm font-bold text-[#121417] dark:text-[#ececec]">
                    Weekly Schedule — {activeRoom.name} ({activeRoom.code})
                  </h3>
                </div>
                <span className="text-xs text-[#5b616b] dark:text-[#8c9199]">
                  Capacity: {activeRoom.capacity} seats · Type: {activeRoom.type}
                </span>
              </div>

              <div className="overflow-x-auto [scrollbar-width:thin]">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <TimetableGridHeader
                      columns={layout.columns}
                      periodTimings={department.periodTimings}
                      breaks={breaks}
                    />
                  </thead>
                  <tbody>
                    {department.workingDays.map((day, dayIndex) => (
                      <tr key={day} className="border-t border-[#e1e4e8] dark:border-[#2a2a2d]">
                        <th
                          scope="row"
                          className="w-24 px-3 py-3 text-left font-bold text-[#121417] dark:text-[#ececec] bg-[#f8f9fa] dark:bg-[#141416]"
                        >
                          {day}
                        </th>

                        {layout.columns.map((col, colIdx) => {
                          if (col.kind === 'break') {
                            return (
                              <td
                                key={colIdx}
                                className="bg-[#fdf6e9] dark:bg-[#251f15] p-2 text-center text-[10px] font-semibold text-[#92690e] dark:text-[#d4a742] align-middle border-x border-[#f0dfb8] dark:border-[#3d3322]"
                              >
                                {col.name}
                              </td>
                            );
                          }

                          const slotKey = `${dayIndex}:${col.teachingIndex}`;
                          const cell = roomSessionsBySlot.get(slotKey);

                          if (cell) {
                            return (
                              <td
                                key={colIdx}
                                className={`p-2 align-top border border-[#e1e4e8] dark:border-[#2a2a2d] transition-all ${
                                  cell.type === 'LAB'
                                    ? 'bg-[#f3f0fc] dark:bg-[#201934] border-purple-200 dark:border-purple-900/60'
                                    : 'bg-[#edf3fe] dark:bg-[#172238] border-blue-200 dark:border-blue-900/60'
                                }`}
                              >
                                <div className="space-y-0.5">
                                  <div className="flex items-center justify-between gap-1">
                                    <span className="font-bold text-[#121417] dark:text-[#ececec]">
                                      {cell.subjectCode}
                                    </span>
                                    <span
                                      className={`text-[9px] font-bold px-1 rounded ${
                                        cell.type === 'LAB'
                                          ? 'bg-purple-200 text-purple-800 dark:bg-purple-900 dark:text-purple-200'
                                          : 'bg-blue-200 text-blue-800 dark:bg-blue-900 dark:text-blue-200'
                                      }`}
                                    >
                                      {cell.sectionName}
                                    </span>
                                  </div>
                                  <span className="block text-[11px] text-[#5b616b] dark:text-[#a1a1a6] truncate">
                                    {cell.facultyName}
                                  </span>
                                </div>
                              </td>
                            );
                          }

                          // Empty / Vacant slot
                          return (
                            <td
                              key={colIdx}
                              className="p-2 align-middle text-center border border-[#e1e4e8]/60 dark:border-[#2a2a2d]/60 bg-white dark:bg-[#18181a] hover:bg-emerald-50/30 transition-colors"
                            >
                              <span className="inline-flex items-center gap-1 text-[10px] text-emerald-600/80 dark:text-emerald-400/80 font-medium">
                                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 inline-block" />
                                Vacant
                              </span>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
