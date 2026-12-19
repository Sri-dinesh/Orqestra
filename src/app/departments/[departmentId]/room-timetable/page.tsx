'use client';

import { RequireAuthWrapper } from '@/features/auth/RequireAuth';
import { RoomTimetablePage } from '@/features/timetable-editor/RoomTimetablePage';

export default function DepartmentRoomTimetableRoute() {
  return (
    <RequireAuthWrapper>
      <RoomTimetablePage />
    </RequireAuthWrapper>
  );
}
