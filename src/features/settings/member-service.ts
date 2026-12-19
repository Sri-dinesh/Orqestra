import { fetchWithAuth } from '@/auth/request';

export interface InstitutionMemberDto {
  id: string;
  userId: string;
  role: 'ADMIN' | 'HOD' | 'PRINCIPAL' | 'FACULTY' | 'STUDENT';
  departmentId: string | null;
  facultyId: string | null;
  sectionId?: string | null;
  createdAt: string;
  user: {
    id: string;
    email: string;
    name: string | null;
  } | null;
}

export interface MemberInvitationDto {
  id: string;
  email: string;
  role: 'ADMIN' | 'HOD' | 'PRINCIPAL' | 'FACULTY' | 'STUDENT';
  departmentId: string | null;
  facultyId: string | null;
  sectionId?: string | null;
  status: 'PENDING' | 'ACCEPTED' | 'REVOKED';
  token?: string;
  expiresAt: string;
  createdAt: string;
}

export interface InvitationDetailsDto {
  id: string;
  email: string;
  role: 'ADMIN' | 'HOD' | 'PRINCIPAL' | 'FACULTY' | 'STUDENT';
  institutionId: string;
  institutionName: string;
  institutionCode: string | null;
  logoDataUrl: string | null;
  departmentId: string | null;
  departmentName: string | null;
  facultyId: string | null;
  sectionId?: string | null;
  expiresAt: string;
  status: 'PENDING' | 'ACCEPTED' | 'REVOKED' | 'EXPIRED';
}

export interface MembersResponse {
  members: InstitutionMemberDto[];
  invitations: MemberInvitationDto[];
  currentUserId: string;
  currentRole: 'ADMIN' | 'HOD' | 'FACULTY';
}

export async function fetchMembersAndInvitations(): Promise<MembersResponse> {
  const res = await fetchWithAuth('/api/members', {
    method: 'GET',
  });
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || `Failed to fetch members: ${res.statusText}`);
  }
  return res.json();
}

export async function inviteColleague(data: {
  email: string;
  role: 'ADMIN' | 'HOD' | 'PRINCIPAL' | 'FACULTY' | 'STUDENT';
  departmentId?: string;
  facultyId?: string;
  sectionId?: string;
}): Promise<MemberInvitationDto> {
  const res = await fetchWithAuth('/api/members/invite', {
    method: 'POST',
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || `Failed to invite colleague: ${res.statusText}`);
  }
  const body = await res.json();
  return body.invitation;
}

export async function updateMemberRole(
  memberId: string,
  patch: {
    role?: 'ADMIN' | 'HOD' | 'PRINCIPAL' | 'FACULTY' | 'STUDENT';
    departmentId?: string | null;
    facultyId?: string | null;
    sectionId?: string | null;
  },
): Promise<InstitutionMemberDto> {
  const res = await fetchWithAuth(`/api/members/${encodeURIComponent(memberId)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || `Failed to update member: ${res.statusText}`);
  }
  const body = await res.json();
  return body.member;
}

export async function removeMemberOrInvitation(memberId: string): Promise<void> {
  const res = await fetchWithAuth(`/api/members/${encodeURIComponent(memberId)}`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || `Failed to remove member: ${res.statusText}`);
  }
}

export async function fetchInvitationByToken(token: string): Promise<{ valid: boolean; invitation?: InvitationDetailsDto; error?: string; status?: string }> {
  const res = await fetch(`/api/invitations/${encodeURIComponent(token)}`, {
    method: 'GET',
    credentials: 'include',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { valid: false, error: data.error || 'Failed to verify invitation.', status: data.status };
  }
  return data;
}

export async function acceptInvitation(token: string): Promise<{ ok: boolean; membership: { id: string; role: 'ADMIN' | 'HOD' | 'PRINCIPAL' | 'FACULTY' | 'STUDENT'; institutionId: string; departmentId: string | null; facultyId: string | null; sectionId: string | null }; message?: string }> {
  const res = await fetchWithAuth(`/api/invitations/${encodeURIComponent(token)}/accept`, {
    method: 'POST',
  });
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || `Failed to accept invitation: ${res.statusText}`);
  }
  return res.json();
}

export async function adjustMyRole(data: {
  role: 'ADMIN' | 'HOD' | 'PRINCIPAL' | 'FACULTY' | 'STUDENT';
  departmentId?: string | null;
  facultyId?: string | null;
  sectionId?: string | null;
}): Promise<{ ok: boolean; membership: { role: 'ADMIN' | 'HOD' | 'PRINCIPAL' | 'FACULTY' | 'STUDENT'; departmentId: string | null; facultyId: string | null; sectionId: string | null; institutionId: string }; message?: string }> {
  const res = await fetchWithAuth('/api/members/me/role', {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || `Failed to update role: ${res.statusText}`);
  }
  return res.json();
}
