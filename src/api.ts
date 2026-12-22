// Frontend client for the dashboard backend (which proxies to Companion).

import type { Church } from './types';
// The row shape lives with the widget that renders it; this file mirrors the
// server's stored config, and a hand-kept second copy of a nested shape is the
// kind of duplicate that drifts silently.
import type { CompanionVariableRow } from './widgets/types';

export interface RoomMode {
  id: string;
  label: string;
  color: string;
  isStandby: boolean;
}

export interface RoomMeta {
  id: string;
  name: string;
  site: string | null;
  hasCompanion: boolean;
  /** Whether this room exposes its operator-defined Room Mode control surface. */
  roomModeEnabled?: boolean;
  companionSurfaceEnabled?: boolean;
  analysisSource?: AnalysisSource | null;
  modes: RoomMode[];
}

export interface Protection {
  active: boolean;
  label: string | null;
  lockedModes: string[];
  enforced: boolean;
}

export interface RoomState {
  mode: string | null;
  raw: string;
  online: boolean;
  source: 'companion' | 'mock';
  protection: Protection;
  error?: string;
  /** Companion is reachable but has no custom variable by this name, so the
   *  room's mode is unknown without Companion being down. */
  missingVariable?: string;
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: requestHeaders() });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json() as Promise<T>;
}

export const getRoom = (id: string) =>
  getJson<RoomMeta>(`/api/rooms/${encodeURIComponent(id)}`);

export const getRooms = () => getJson<RoomMeta[]>('/api/rooms');

export const getRoomState = (id: string) =>
  getJson<RoomState>(`/api/rooms/${encodeURIComponent(id)}/state`);

export interface ProPresenterCue { index: number; number: number; thumbnailIndex?: number; text: string; note: string | null; section: string; color: string | null; }
export interface ProPresenterItem { index: number; title: string; presentationTitle?: string | null; presentationUuid: string | null; triggerable: boolean; placeholder: boolean; isPco: boolean; slides: ProPresenterCue[]; }
export interface ProPresenterState { full?: boolean; connected?: boolean; focusedPlaylist?: { name: string | null; items: ProPresenterItem[] }; runtime: { activePresentationUuid: string | null; activePlaylistIndex: number | null; activeCueIndex: number | null; activeCueNumber: number | null; totalCues: number | null; timers: Array<{ uuid: string | null; name: string; state: string; remainingSeconds: number | null }>; video: { name: string | null; seconds: number | null; duration: number } | null } | null; }

export async function proPresenterControl(roomId: string, input: { viewId?: string; widgetId?: string; action: 'previous' | 'next' | 'previous-item' | 'next-item' | 'presentation' | 'cue'; playlistIndex?: number; cueIndex?: number; presentationUuid?: string | null; isPco?: boolean }) {
  const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/propresenter/control`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...requestHeaders() }, body: JSON.stringify(input) });
  await requireOk(res);
}

/** Thrown when a mode change is locked and the override PIN was missing/wrong. */
export class OverrideRequiredError extends Error {
  constructor() {
    super('override_required');
    this.name = 'OverrideRequiredError';
  }
}

export async function setRoomMode(
  id: string,
  mode: string,
  overridePin?: string,
): Promise<RoomState> {
  const res = await fetch(`/api/rooms/${encodeURIComponent(id)}/mode`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify({ mode, overridePin }),
  });
  if (res.status === 403) {
    const body = await res.clone().json().catch(() => ({}));
    if (body.error === 'override_required') throw new OverrideRequiredError();
  }
  await requireOk(res);
  return res.json() as Promise<RoomState>;
}

// ── Admin auth (bearer token in localStorage) ─────────────────────────────────

const TOKEN_KEY = 'pm_admin_token';
const STATION_KEY = 'pm_station_token';
export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (t: string) => {
  localStorage.setItem(TOKEN_KEY, t);
  window.dispatchEvent(new Event('prodmesh:auth-changed'));
};
export const clearToken = () => {
  localStorage.removeItem(TOKEN_KEY);
  window.dispatchEvent(new Event('prodmesh:auth-changed'));
};

export const getStationToken = () => localStorage.getItem(STATION_KEY);
export const setStationToken = (token: string) => localStorage.setItem(STATION_KEY, token);
export const clearStationIdentity = () => {
  localStorage.removeItem(STATION_KEY);
  localStorage.removeItem(TOKEN_KEY);
  window.dispatchEvent(new Event('prodmesh:auth-changed'));
};

function requestHeaders(): Record<string, string> {
  const t = getToken();
  const station = getStationToken();
  return {
    ...(t ? { Authorization: `Bearer ${t}` } : {}),
    ...(station ? { 'X-Prodmesh-Station': station } : {}),
  };
}

/** Ask the shell to open the identity dialog, naming the missing authority.
 *  Also called by a page that knows up front it cannot act, so "Log in" is a
 *  button rather than something to work out. */
export function requestAuth(permission?: string, label?: string) {
  window.dispatchEvent(new CustomEvent('prodmesh:auth-required', { detail: { permission, label } }));
}

/**
 * A refusal for want of a permission, distinguishable from every other failure.
 *
 * It exists because callers must be able to say the true thing: `authenticated`
 * separates "log in to do this" (401 — nobody is logged in) from "your account
 * cannot do this" (403 — logged in, wrong permissions). Told apart only by
 * status code; a caller matching on the message cannot tell them apart at all.
 */
export class PermissionError extends Error {
  permission: string;
  label: string;
  authenticated: boolean;

  constructor(permission: string, label: string, authenticated: boolean) {
    super('permission_required');
    this.name = 'PermissionError';
    this.permission = permission;
    this.label = label;
    this.authenticated = authenticated;
  }
}

async function requireOk(res: Response) {
  if (res.status === 401 || res.status === 403) {
    const body = await res.clone().json().catch(() => ({}));
    if (body.error === 'permission_required') {
      requestAuth(body.permission, body.label);
      throw new PermissionError(body.permission, body.label ?? body.permission, res.status === 403);
    }
  }
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`);
}

/** Begin OAuth in an authenticated fetch, then hand the browser to Restream. */
export async function connectRestream() {
  const res = await fetch('/api/integrations/restream/connect', { method: 'POST', headers: requestHeaders() });
  await requireOk(res);
  const body = await res.json() as { url?: string };
  if (!body.url) throw new Error('ProdMesh did not receive a Restream authorization URL.');
  window.location.assign(body.url);
}

export const getRestreamConfig = () => getJson<{ redirectUrl: string }>('/api/integrations/restream/config');

export interface ResiStatus {
  connected: boolean;
  configured: boolean;
  live: boolean;
  health: 'healthy' | 'warning' | 'critical' | 'offline' | 'connection-lost';
  title: string;
  error?: string;
  playerUrl?: string | null;
  encoder?: { online?: boolean; name?: string };
  video?: string;
  audio?: string;
  destination?: string;
  startedAt?: string;
  viewers?: number;
  peakViewers?: number;
  totalViews?: number;
  averageWatchTime?: string;
  warnings?: string[];
  errors?: string[];
  capabilities: { player: boolean; viewers: boolean; telemetry: boolean };
}

export async function checkResiConnection() {
  const res = await fetch('/api/integrations/resi/check', { method: 'POST', headers: requestHeaders() });
  const body = await res.json().catch(() => null) as ResiStatus | null;
  if (!res.ok) throw new Error(body?.error ?? 'Resi could not be reached');
  return body!;
}

export interface ObsStatus {
  configured: boolean;
  connected: boolean;
  streaming: boolean;
  streamReconnecting?: boolean;
  recording: boolean;
  recordingPaused: boolean;
  streamDurationMs: number;
  recordDurationMs: number;
  activeFps: number | null;
  bitrateKbps: number | null;
  droppedFrames: number;
  droppedFramesPercent: number;
  droppedFramesWarning?: number;
  programScene: string | null;
  programSources: string[];
  audioDb: number | null;
  audioStatus: 'active' | 'no-signal';
  primaryAudioInput: string | null;
  sourceOptions: string[];
  cpuUsage: number | null;
  diskFreeGb: number | null;
  previewImageUrl: string | null;
  error?: string;
  disabled?: boolean;
}

export interface Station {
  id: string;
  name: string;
  campusId: string | null;
  roomId: string | null;
  /** Read-only mode (nobody logged in) browses only the assigned room. */
  roomOnly: boolean;
  /** A display this station renders full-screen. Null for an ordinary browser. */
  viewId?: string | null;
  viewSlug?: string | null;
}

export interface ManagedStation extends Station {
  createdAt: number;
  lastSeen: number;
  current: boolean;
  viewName?: string | null;
}

export interface CurrentUser {
  id: string;
  username: string;
  displayName: string;
  planningCenterPersonId: string | null;
  avatarUrl?: string | null;
  /** The linked server a visitor comes from (ADR 0018); null for local users. */
  originSystemId?: string | null;
}

export interface AuthStatus {
  authenticated: boolean;
  admin: boolean;
  setupNeeded: boolean;
  user: CurrentUser | null;
  permissions: string[];
  station: Station | null;
  /** Signed in from a linked server: not this building's station to name. */
  visitor?: { systemId: string; server: string | null } | null;
}

export const getAuthStatus = () =>
  fetch('/api/auth/status', { headers: requestHeaders() }).then((r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json() as Promise<AuthStatus>;
  });

export async function loginAdmin(pin: string): Promise<boolean> {
  const res = await fetch('/api/auth/admin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify({ pin }),
  });
  if (!res.ok) return false;
  const { token } = await res.json();
  setToken(token);
  return true;
}

export async function logoutAdmin(): Promise<void> {
  await fetch('/api/auth/logout', { method: 'POST', headers: requestHeaders() }).catch(() => {});
  clearToken();
}

export async function registerStation(input: { name: string; campusId?: string | null; roomId?: string | null }): Promise<Station> {
  const res = await fetch('/api/stations/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  await requireOk(res);
  const { station } = (await res.json()) as { station: Station & { token: string } };
  setStationToken(station.token);
  return station;
}

export const getStations = () => getJson<{ stations: ManagedStation[] }>('/api/stations');

export async function updateStation(
  stationId: string,
  input: {
    name: string;
    campusId: string | null;
    roomId: string | null;
    roomOnly: boolean;
    viewId?: string | null;
  },
): Promise<ManagedStation> {
  const res = await fetch(`/api/stations/${encodeURIComponent(stationId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify(input),
  });
  await requireOk(res);
  const station = ((await res.json()) as { station: ManagedStation }).station;
  if (station.current) window.dispatchEvent(new Event('prodmesh:auth-changed'));
  return station;
}

// ── Service tokens (ADR 0013) — credentials for apps, not people ──────────────

export interface ServiceToken {
  id: string;
  name: string;
  /** The first characters of the token, to tell tokens apart. */
  hint: string;
  permissions: string[];
  createdBy: string | null;
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
}

export interface GrantablePermission { id: string; label: string; description: string }

export const getServiceTokens = () =>
  getJson<{ tokens: ServiceToken[]; grantable: GrantablePermission[] }>('/api/tokens');

/** Returns the plaintext token. This is the only time it exists anywhere. */
export async function createServiceToken(input: { name: string; permissions: string[] }) {
  const res = await fetch('/api/tokens', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify(input),
  });
  await requireOk(res);
  return res.json() as Promise<{ token: string; serviceToken: ServiceToken }>;
}

export async function revokeServiceToken(tokenId: string): Promise<ServiceToken> {
  const res = await fetch(`/api/tokens/${encodeURIComponent(tokenId)}`, {
    method: 'DELETE',
    headers: requestHeaders(),
  });
  await requireOk(res);
  return ((await res.json()) as { serviceToken: ServiceToken }).serviceToken;
}

export async function revokeStation(stationId: string): Promise<{ current: boolean }> {
  const res = await fetch(`/api/stations/${encodeURIComponent(stationId)}`, {
    method: 'DELETE',
    headers: requestHeaders(),
  });
  await requireOk(res);
  const result = (await res.json()) as { current: boolean };
  if (result.current) clearStationIdentity();
  return result;
}

export async function loginUser(username: string, pin: string): Promise<AuthStatus> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify({ username, pin }),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? 'Login failed');
  const { token } = await res.json();
  setToken(token);
  return getAuthStatus();
}

export interface PermissionGroup {
  id: string;
  name: string;
  systemKey: string | null;
  permissions: string[];
}

export interface ManagedUser extends CurrentUser {
  active: boolean;
  groups: PermissionGroup[];
  permissions: string[];
}

export interface UserDirectory {
  users: ManagedUser[];
  groups: PermissionGroup[];
  permissions: { id: string; label: string; description: string }[];
  /** People who arrived from linked servers (ADR 0018). Read-only here. */
  visitors?: Visitor[];
}

export interface Visitor {
  id: string;
  username: string;
  displayName: string;
  originSystemId: string;
  serverName: string | null;
  groups: string[];
  permissions: string[];
  active: boolean;
  lastArrivedAt: number | null;
}

export const getUserDirectory = () => getJson<UserDirectory>('/api/users');

export interface PlanningCenterPerson {
  id: string;
  name: string;
  avatarUrl: string | null;
  /** Archived or inactive in Services — still linkable, but worth flagging. */
  inactive?: boolean;
}

/** The service types this Planning Center token can see. `configured: false`
 *  means no token is connected, so the id has to be entered by hand. */
export const getPlanningCenterServiceTypes = () =>
  getJson<{ configured: boolean; serviceTypes: PcServiceTypeOption[] }>('/api/planning-center/service-types');

/** A service type as Planning Center offers it. `folder` is its path — the
 *  campus and ministry it sits under — and is display-only: five names in a
 *  real account are duplicated, so the path is the only thing telling them
 *  apart. What a room STORES is still just {id, name}. */
export interface PcServiceTypeOption extends PcServiceType {
  folder: string;
}

/** Name search over Planning Center Services people. `configured: false` means
 *  no token is connected, so the person ID has to be entered by hand. */
export const searchPlanningCenterPeople = (query: string) =>
  getJson<{ configured: boolean; people: PlanningCenterPerson[] }>(
    `/api/planning-center/people?q=${encodeURIComponent(query)}`,
  );

export async function createUser(input: {
  username: string;
  displayName: string;
  pin: string;
  planningCenterPersonId?: string | null;
  groupIds: string[];
}): Promise<ManagedUser> {
  const res = await fetch('/api/users', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify(input),
  });
  await requireOk(res);
  return ((await res.json()) as { user: ManagedUser }).user;
}

export async function setUserGroups(userId: string, groupIds: string[]): Promise<ManagedUser> {
  const res = await fetch(`/api/users/${encodeURIComponent(userId)}/groups`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify({ groupIds }),
  });
  await requireOk(res);
  return ((await res.json()) as { user: ManagedUser }).user;
}

/** Change your own PIN. Needs the current one — a session only proves somebody
 *  is at a browser that was signed in. Every session ends, this one included. */
export async function changeOwnPin(currentPin: string, newPin: string): Promise<void> {
  const res = await fetch('/api/auth/pin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify({ currentPin, newPin }),
  });
  await requireOk(res);
}

/** Reset somebody else's PIN. Full administrators only — see the route. */
export async function resetUserPin(userId: string, pin: string): Promise<ManagedUser> {
  const res = await fetch(`/api/users/${encodeURIComponent(userId)}/pin`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify({ pin }),
  });
  await requireOk(res);
  return ((await res.json()) as { user: ManagedUser }).user;
}

/** Revoke or restore access. Not a delete: the audit trail points at the row. */
/** Remove an account for good (#57). Its name stays on the audit log. */
export async function removeUser(userId: string): Promise<void> {
  const res = await fetch(`/api/users/${encodeURIComponent(userId)}`, {
    method: 'DELETE',
    headers: requestHeaders(),
  });
  await requireOk(res);
}

export async function setUserActive(userId: string, active: boolean): Promise<ManagedUser> {
  const res = await fetch(`/api/users/${encodeURIComponent(userId)}/active`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify({ active }),
  });
  await requireOk(res);
  return ((await res.json()) as { user: ManagedUser }).user;
}

export async function updateGroup(groupId: string, input: { name?: string; permissions?: string[] }): Promise<PermissionGroup> {
  const res = await fetch(`/api/groups/${encodeURIComponent(groupId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify(input),
  });
  await requireOk(res);
  return ((await res.json()) as { group: PermissionGroup }).group;
}

export async function createGroup(name: string, permissions: string[]): Promise<PermissionGroup> {
  const res = await fetch('/api/groups', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify({ name, permissions }),
  });
  await requireOk(res);
  return ((await res.json()) as { group: PermissionGroup }).group;
}

// ── Settings ──────────────────────────────────────────────────────────────────

export interface ScheduleWindow {
  id: string;
  label: string;
  days: number[];
  start: string;
  end: string;
  lock: string[];
}

export interface Settings {
  pins: { adminSet: boolean; overrideSet: boolean };
  schedules: Record<string, ScheduleWindow[]>;
}

export const getSettings = () =>
  fetch('/api/settings', { headers: requestHeaders() }).then((r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json() as Promise<Settings>;
  });

/** Set/clear PINs. Empty string clears; undefined leaves unchanged. Admin
 *  bootstrap (first admin PIN) works without a token. */
export async function setPins(pins: { admin?: string; override?: string }): Promise<void> {
  const res = await fetch('/api/settings/pins', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify(pins),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

export async function saveSchedules(
  schedules: Record<string, ScheduleWindow[]>,
): Promise<void> {
  const res = await fetch('/api/settings/schedules', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify({ schedules }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

// ── Checklist templates (per event type, edited in Admin) ────────────────────

export interface TemplateItem {
  id?: string; // omitted for new items — the server assigns a stable slug
  label: string;
  action?: { type: 'mode'; mode: string } | null;
}

export interface ChecklistTemplatesInfo {
  templates: Record<string, TemplateItem[]>; // keyed by service type id, '*' = default
  serviceTypes: { id: string; name: string }[];
  modes: { id: string; label: string }[];
}

export const getChecklistTemplates = () =>
  getJson<ChecklistTemplatesInfo>('/api/checklist-templates');

export async function saveChecklistTemplate(
  serviceTypeId: string,
  items: TemplateItem[],
): Promise<Record<string, TemplateItem[]>> {
  const res = await fetch(`/api/checklist-templates/${encodeURIComponent(serviceTypeId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify({ items }),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`);
  return ((await res.json()) as { templates: Record<string, TemplateItem[]> }).templates;
}

export async function deleteChecklistTemplate(
  serviceTypeId: string,
): Promise<Record<string, TemplateItem[]>> {
  const res = await fetch(`/api/checklist-templates/${encodeURIComponent(serviceTypeId)}`, {
    method: 'DELETE',
    headers: requestHeaders(),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return ((await res.json()) as { templates: Record<string, TemplateItem[]> }).templates;
}

// ── System ────────────────────────────────────────────────────────────────────

export interface Version {
  /** Release version from package.json or the build stamp, e.g. "1.0.0". */
  version: string;
  commit: string;
  subject: string;
  /** Where commit/subject came from: a build stamp, git, or neither. */
  source: 'build' | 'git' | 'package';
  /** How this copy was installed — decides whether it can update itself. */
  deployment: 'git' | 'container' | 'package';
  update: {
    supported: boolean;
    strategy: 'git' | 'container' | 'manual';
    /** What to do instead, when the app can't update itself. */
    reason: string | null;
  };
}

export const getVersion = () => getJson<Version>('/api/system/version');

/** This installation's identity (#49): what another campus pins when it pairs. */
export interface SystemIdentity {
  systemId: string;
  name: string;
  /** True while no name is set and the institution name stands in. */
  nameIsDefault: boolean;
  createdAt: number;
  signingPublicKey: string;
  tlsFingerprint: string;
}

export const getSystemIdentity = () => getJson<SystemIdentity>('/api/system/identity');

// ── Federation (ADR 0017): pairing with another campus's ProdMesh ─────────────

export interface FederationPeer {
  systemId: string;
  name: string;
  address: string;
  fingerprint: string;
  state: 'pending' | 'paired' | 'removed';
  /** Who must act before the pair is live: an admin here, or the other site. */
  awaiting: 'us' | 'them' | null;
  createdAt: number;
  pairedAt: number | null;
  lastSeenAt: number | null;
  /** 'unpaired_by_peer', or a reachability message. */
  lastError: string | null;
  clockSkewMs: number | null;
  /** From its last answer, when this server has heard from it since starting. */
  version?: string | null;
  /** False when it runs a build from before linked campuses (ADR 0018). */
  sharesCampuses?: boolean;
  /** What people from this server may do here. */
  visitorRules?: VisitorRule[];
}

export interface FederationOverview {
  config: {
    enabled: boolean;
    bind: string;
    port: number;
    address: string;
    effectiveAddress: string;
    dashboardUrl: string;
    effectiveDashboardUrl: string;
    interfaces: { name: string; address: string }[];
    warnAllInterfaces: boolean;
  };
  listener: { listening: boolean; host: string | null; port: number | null; error: string | null };
  identity: { systemId: string; name: string; tlsFingerprint: string };
  peers: FederationPeer[];
  tokens: { id: string; createdAt: number; expiresAt: number }[];
  /** What may be granted to visitors at all. */
  visitorPermissions?: { id: string; label: string; description: string }[];
}

/** `group` is a group name at their server, or '*' for everyone from it. */
export interface VisitorRule { group: string; permissions: string[] }

export const getFederation = () => getJson<FederationOverview>('/api/federation');

// ── Other servers' campuses (ADR 0018) ───────────────────────────────────────

export interface RemoteCampus { id: string; name: string; rooms: { id: string; name: string }[] }

/** A linked server, as the dashboard sees it: what it runs and where to open it. */
export interface RemoteServer {
  systemId: string;
  name: string;
  /** Where a browser opens that server, or null if it gave none usable. */
  dashboardUrl: string | null;
  reachable: boolean;
  lastSeenAt: number | null;
  fetchedAt: number;
  campuses: RemoteCampus[];
}

export const getRemoteCampuses = () => getJson<RemoteServer[]>('/api/federation/campuses');

export const setVisitorRules = (systemId: string, rules: VisitorRule[]) =>
  federationCall('PUT', `/peers/${encodeURIComponent(systemId)}/visitors`, { rules });

/** Leaving: a signed pass to another server, as a URL to navigate to. */
export const visitServer = (systemId: string, path: string) =>
  federationCall<{ url: string }>('POST', '/visit', { systemId, path });

/** Arriving: trade a pass from a linked server for a session here. */
export async function arriveWithPass(pass: string) {
  const res = await fetch('/api/federation/arrive', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pass }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error ?? `HTTP ${res.status}`), { reason: body.reason as string | undefined });
  return body as { token: string; user: CurrentUser; permissions: string[]; server: string; expiresAt: number };
}

// A browser that arrived from a linked server, signed in or not, is not one of
// this building's stations. Remembered so the shell does not ask it to name
// itself (ADR 0018); it can still register from the account menu.
const VISITING_KEY = 'pm_visiting';
export const markVisiting = () => { try { localStorage.setItem(VISITING_KEY, '1'); } catch { /* private mode */ } };
export const isVisiting = () => { try { return localStorage.getItem(VISITING_KEY) === '1'; } catch { return false; } };

/** Every value carries when the other server last confirmed it, or null. */
export interface RemoteRoomDigest {
  mode?: { id: string | null; label: string | null; color: string | null; online: boolean | null; locked: boolean | null; observedAt: number | null };
  show?: { active: boolean; startedAt: number | null; observedAt: number | null };
  health?: { integrations: { id: string; label: string; state: 'ok' | 'down' | 'mock' | 'unknown' }[]; observedAt: number | null };
  next?: { title: string | null; dates: string | null; at: number | null; observedAt: number | null } | null;
}

export interface RemoteDigest {
  systemId: string;
  reachable: boolean;
  fetchedAt: number;
  error: string | null;
  rooms: Record<string, RemoteRoomDigest>;
}

async function federationCall<T = FederationOverview>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/federation${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  await requireOk(res);
  return res.json() as Promise<T>;
}

export const saveFederationConfig = (input: Partial<{ enabled: boolean; bind: string; port: number; address: string; dashboardUrl: string }>) =>
  federationCall('PUT', '', input);
export const createJoinToken = () => federationCall<{ id: string; token: string; expiresAt: number }>('POST', '/tokens');
export const cancelJoinToken = (id: string) => federationCall('DELETE', `/tokens/${encodeURIComponent(id)}`);
export const redeemJoinToken = (token: string) => federationCall('POST', '/redeem', { token });
export const acceptPeer = (systemId: string) => federationCall('POST', `/peers/${encodeURIComponent(systemId)}/accept`);
export const checkPeer = (systemId: string) => federationCall('POST', `/peers/${encodeURIComponent(systemId)}/probe`);
export const setPeerAddress = (systemId: string, address: string) =>
  federationCall('PUT', `/peers/${encodeURIComponent(systemId)}`, { address });
export const removePeer = (systemId: string) => federationCall('DELETE', `/peers/${encodeURIComponent(systemId)}`);

export async function setSystemName(name: string): Promise<SystemIdentity> {
  const res = await fetch('/api/system/identity', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify({ name }),
  });
  await requireOk(res);
  return res.json() as Promise<SystemIdentity>;
}

/** Telemetry consent and this server's own run history (ADR 0022). */
export interface TelemetryState {
  enabled: boolean;
  /** When an admin last chose, either way; null until someone has. */
  decidedAt: number | null;
  /** PRODMESH_TELEMETRY=off: decided by the server's environment, not Admin. */
  lockedOff: boolean;
  /** The sender's state. Absent from older servers. */
  sending?: {
    /** False until the receiving end exists: nothing can be sent. */
    endpoint: boolean;
    lastSentAt: number | null;
    lastAttemptAt: number | null;
    lastResult: 'sent' | 'rejected' | 'refused' | 'stopped' | 'failed' | null;
    lastError: string | null;
    backoffUntil: number | null;
    queued: boolean;
    /** The receiving end no longer accepts this version's reports. */
    stopped: boolean;
  };
  lifecycle: {
    since: number;
    boots: number;
    uncleanExits: number;
    lastUnclean: {
      version: string;
      lastAliveAt: number | null;
      uptimeMs: number | null;
      error: { name: string; message: string; origin: string } | null;
    } | null;
  } | null;
}

export const getTelemetry = () => getJson<TelemetryState>('/api/system/telemetry');

export async function setTelemetryEnabled(enabled: boolean): Promise<TelemetryState> {
  const res = await fetch('/api/system/telemetry', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify({ enabled }),
  });
  await requireOk(res);
  return res.json() as Promise<TelemetryState>;
}

/** The next report, exactly as it would be sent, and the schema's verdict on it. */
export interface TelemetryPreview {
  report: Record<string, unknown>;
  problems: string[];
}

export const getTelemetryPreview = () => getJson<TelemetryPreview>('/api/system/telemetry/preview');

export async function resetTelemetryId(): Promise<void> {
  const res = await fetch('/api/system/telemetry/reset-id', { method: 'POST', headers: requestHeaders() });
  await requireOk(res);
}

// Institution topology (name, sites, Quick Access tiles) — server-owned per
// ADR 0009; the Admin → Campuses editor saves the whole tree transactionally.
export const getConfig = () => getJson<Church>('/api/config');

// ── First-run setup ──────────────────────────────────────────────────────────

/** Whether the setup wizard still owns this install, and how far it got. */
export interface SetupState {
  needed: boolean;
  completedAt: number | null;
  adminPinSet: boolean;
  hasCampus: boolean;
}

export const getSetupState = () => getJson<SetupState>('/api/setup');

export async function completeSetup(): Promise<SetupState> {
  const res = await fetch('/api/setup/complete', { method: 'POST', headers: requestHeaders() });
  await requireOk(res);
  return res.json();
}

// ── Secrets (write-only) ─────────────────────────────────────────────────────

/** What is configured — deliberately never the credential itself. */
export interface SecretField {
  path: string;
  label: string;
  /** false = not a credential (a channel name), so `value` is populated. */
  secret: boolean;
  /** Stored for a feature that doesn't exist yet — excluded from `configured`. */
  optional: boolean;
  note: string | null;
  set: boolean;
  length: number;
  value: string | null;
  /** An env var is winning, so editing here would have no effect. */
  env: boolean;
}

/** One card per integration. */
export interface SecretGroup {
  id: string;
  label: string;
  hint: string;
  fields: SecretField[];
  configured: boolean;
}

export const getSecrets = () => getJson<{ secrets: SecretGroup[] }>('/api/secrets');

export async function saveSecrets(updates: Record<string, string>): Promise<{ secrets: SecretGroup[] }> {
  const res = await fetch('/api/secrets', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify({ updates }),
  });
  await requireOk(res);
  return res.json();
}

/** Do the stored credentials actually work? null = not configured. */
export const checkIntegrations = () =>
  getJson<{ planningCenter: boolean | null; reason?: string }>('/api/secrets/check');

export type IntegrationEnabled = Record<string, boolean>;
export const getEnabledIntegrations = () => getJson<{ enabled: IntegrationEnabled }>('/api/integrations');
export async function setIntegrationEnabled(id: string, enabled: boolean) {
  const res = await fetch(`/api/settings/integrations/${encodeURIComponent(id)}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', ...requestHeaders() }, body: JSON.stringify({ enabled }),
  });
  await requireOk(res);
  return res.json() as Promise<{ enabled: IntegrationEnabled }>;
}

// ── Branding ─────────────────────────────────────────────────────────────────

/** The institution's logo endpoint. 404s when no override is set, which is the
 *  signal to fall back to the bundled ProdMesh mark. The cache-buster makes a
 *  fresh upload appear without a reload. */
export const logoSrc = (stamp?: number | null) =>
  `/api/branding/logo${stamp ? `?v=${stamp}` : ''}`;

export interface LogoMeta {
  type: string;
  ext: string;
  bytes: number;
  updatedAt: number;
}

export async function uploadLogo(file: File): Promise<LogoMeta> {
  // Raw bytes, not multipart: the server takes the stream directly.
  const res = await fetch('/api/branding/logo', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream', ...requestHeaders() },
    body: file,
  });
  await requireOk(res);
  return (await res.json()) as LogoMeta;
}

export async function clearLogo(): Promise<void> {
  const res = await fetch('/api/branding/logo', { method: 'DELETE', headers: requestHeaders() });
  await requireOk(res);
}

export async function saveConfig(church: Church): Promise<Church> {
  const res = await fetch('/api/config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify(church),
  });
  await requireOk(res);
  return res.json();
}

// Per-room integration connectivity (migrating out of rooms.config.js).
export interface PcServiceType {
  id: string;
  name: string;
}

export type AnalysisSource = 'smaart' | 'rta' | 'open-sound-meter';

// The room's SPL source. `password` is write-only (send to change, omit to
// keep); reads report hasPassword instead. `mock` marks the dev fixture.
export interface AnalysisConfig {
  source: AnalysisSource;
  host?: string;
  port?: number;
  password?: string;
  hasPassword?: boolean;
  logControl?: boolean;
  mock?: boolean;
  /** Room-level dB goals. Edited per widget, but stored on the room: the show
   *  engine stamps them onto every SPL sample whether or not a dashboard is
   *  open. Carried through this editor untouched so saving a host cannot
   *  silently blank them. */
  target?: number;
  limit?: number;
  metric?: string;
}

export interface ProPresenterConfig {
  host: string;
  port?: number;
  timer?: string;
}

export interface ModeConfig {
  id: string;
  label: string;
  color: string;
  match: string;
  press?: { page: number; row: number; column: number };
  isStandby?: boolean;
}

export interface CompanionConfig {
  mock: boolean;
  host?: string;
  port?: number;
  variable?: string;
  /** ID of the Companion emulator surface for this room. Blank means main. */
  emulator?: string;
  /** Keep Companion available while hiding its optional Room Mode controls. */
  roomMode?: boolean;
  /** Embed Companion's own emulator on the ROOM page. Off unless asked for:
   *  its presses skip the permission, lockout and audit a mode change gets. */
  surface?: boolean;
  modes: ModeConfig[];
}

/** Where a room's livestream lives. The room owns the CHANNEL; which video a
 *  given service used is pinned per service time in the show config, because a
 *  channel pre-creates one broadcast per service. */
export interface YouTubeConfig {
  channelId: string | null;
}

/** A room's caption source. `key` is write-only — reads carry `hasKey`. */
export interface CaptionsConfig {
  source: 'prodmesh-caption' | 'prodcom';
  host: string;
  port?: number;
  key?: string;
  hasKey?: boolean;
  channels?: string[];
}
export interface ObsConfig {
  host: string;
  port?: number;
  password?: string;
  hasPassword?: boolean;
  primaryAudioInput?: string;
  droppedFramesWarning?: number;
  previewImageUrl?: string;
}

export interface RoomConnectivity {
  hasServerRoom: boolean;
  planningCenter: { serviceTypes: PcServiceType[] } | null;
  analysis: AnalysisConfig | null;
  captions: CaptionsConfig | null;
  proPresenter: ProPresenterConfig | null;
  companion: CompanionConfig | null;
  youtube: YouTubeConfig | null;
  obs: ObsConfig | null;
  calendar: CalendarBinding | null;
}

/** The Planning Center Calendar room resources that ARE this room. Bound by
 *  id because a church's names are its own ("Auditorium", not ours). */
export interface CalendarBinding {
  resources: { id: string; name: string }[];
}

/** A Calendar room resource; `folder` is its path, usually the campus. */
export interface CalendarResourceOption {
  id: string;
  name: string;
  folder: string;
}

/** `granted: false` means the token works but Calendar is not enabled for it. */
export const getCalendarResources = () =>
  getJson<{ configured: boolean; granted: boolean; resources: CalendarResourceOption[] }>(
    '/api/planning-center/calendar-resources',
  );

export async function saveCalendarBinding(
  roomId: string,
  calendar: CalendarBinding | null,
): Promise<CalendarBinding | null> {
  const res = await fetch(`/api/config/rooms/${roomId}/connectivity/calendar`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', ...requestHeaders() }, body: JSON.stringify({ calendar }),
  });
  await requireOk(res);
  return (await res.json()).calendar;
}

export const getRoomConnectivity = (roomId: string) =>
  getJson<RoomConnectivity>(`/api/config/rooms/${roomId}/connectivity`);

// One integration's live status from the on-demand connectivity probe.
// ok: true = probe succeeded, false = failed, null = nothing to probe
// (simulated, or not contacted yet); detail is the human-readable line.
export interface IntegrationStatus {
  ok: boolean | null;
  detail: string | null;
  at: number;
  mock?: boolean;
}

export interface RoomConnectivityStatus {
  planningCenter: IntegrationStatus | null;
  proPresenter: IntegrationStatus | null;
  companion: IntegrationStatus | null;
  analysis: IntegrationStatus | null;
  obs?: IntegrationStatus | null;
}

export const getRoomConnectivityStatus = (roomId: string) =>
  getJson<RoomConnectivityStatus>(`/api/config/rooms/${roomId}/connectivity/status`);

export interface CompanionEmulator { id: string; name: string }
export const getCompanionEmulators = (roomId: string) =>
  getJson<{ emulators: CompanionEmulator[] }>(`/api/config/rooms/${roomId}/connectivity/companion/emulators`);

export async function savePcServiceTypes(
  roomId: string,
  serviceTypes: PcServiceType[],
): Promise<{ serviceTypes: PcServiceType[] }> {
  const res = await fetch(`/api/config/rooms/${roomId}/connectivity/planning-center`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify({ serviceTypes }),
  });
  await requireOk(res);
  return (await res.json()).planningCenter;
}

export async function saveAnalysis(
  roomId: string,
  analysis: AnalysisConfig | null,
): Promise<AnalysisConfig | null> {
  const res = await fetch(`/api/config/rooms/${roomId}/connectivity/analysis`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify({ analysis }),
  });
  await requireOk(res);
  return (await res.json()).analysis;
}

export const testAnalysisConnection = (roomId: string, analysis: AnalysisConfig) =>
  fetch(`/api/config/rooms/${roomId}/connectivity/analysis/test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify({ analysis }),
  }).then(async (res) => {
    await requireOk(res);
    return res.json() as Promise<{ ok: boolean; detail: string }>;
  });

/** Save a room's caption source. Omitting `key` keeps the stored one — the
 *  editor never receives it, so it cannot send it back. */
export async function saveCaptions(
  roomId: string,
  captions: CaptionsConfig | null,
): Promise<CaptionsConfig | null> {
  const res = await fetch(`/api/config/rooms/${roomId}/connectivity/captions`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify({ captions }),
  });
  await requireOk(res);
  return (await res.json()).captions;
}

export async function saveYouTube(
  roomId: string,
  youtube: YouTubeConfig | null,
): Promise<YouTubeConfig | null> {
  const res = await fetch(`/api/config/rooms/${roomId}/connectivity/youtube`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify({ youtube }),
  });
  await requireOk(res);
  return (await res.json()).youtube;
}

export async function saveProPresenter(
  roomId: string,
  proPresenter: ProPresenterConfig | null,
): Promise<ProPresenterConfig | null> {
  const res = await fetch(`/api/config/rooms/${roomId}/connectivity/propresenter`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify({ proPresenter }),
  });
  await requireOk(res);
  return (await res.json()).proPresenter;
}

export async function saveCompanion(
  roomId: string,
  companion: CompanionConfig,
): Promise<CompanionConfig> {
  const res = await fetch(`/api/config/rooms/${roomId}/connectivity/companion`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify({ companion }),
  });
  await requireOk(res);
  return (await res.json()).companion;
}

export async function saveObs(roomId: string, obs: ObsConfig | null): Promise<ObsConfig | null> {
  const res = await fetch(`/api/config/rooms/${roomId}/connectivity/obs`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', ...requestHeaders() }, body: JSON.stringify({ obs }),
  });
  await requireOk(res);
  return (await res.json()).obs;
}

export interface ServerLogTail {
  exists: boolean;
  file: string;
  /** Where to look instead, when there's no file — differs per deployment. */
  hint?: string;
  size?: number;
  mtime?: number;
  truncated?: boolean;
  lines: string[];
}

export const getServerLog = (lines = 500) =>
  getJson<ServerLogTail>(`/api/system/logs?lines=${lines}`);

export interface AuditEntry {
  id: number;
  ts: number;
  action: string;
  result: string;
  resourceType: string | null;
  resourceId: string | null;
  roomId: string | null;
  planId: string | null;
  userName: string | null;
  username: string | null;
  stationName: string | null;
  /** Set when an app did this with a service token, in place of a station. */
  tokenName: string | null;
  details: Record<string, unknown> | null;
}

export const getAuditLog = (limit = 200) =>
  getJson<{ entries: AuditEntry[] }>(`/api/system/audit?limit=${limit}`);

// ── Issues (alerts), signals and monitoring (#47) ─────────────────────────────
// The server and its code say "alert"; the screen says "issue" (alerts-ux.md).

/** One open or recent issue, as anyone may see it: never an address. */
export interface Issue {
  id: number;
  title: string;
  /** What kind of thing: 'proPresenter', 'companion', 'planningCenter'… */
  integration: string | null;
  /** warning = amber, nothing live is at stake; critical = red, a show is. */
  severity: 'warning' | 'critical';
  state: 'open' | 'acknowledged' | 'resolved';
  roomIds: string[];
  firstSeen: number;
  lastSeen: number;
  count: number;
  flapping: boolean;
  ackedBy: string | null;
  ackedAt: number | null;
  resolvedAt: number | null;
}

export interface ServiceIssue extends Issue {
  claimedAfterMs: number | null;
}

export const getOpenIssues = () => getJson<{ open: Issue[] }>('/api/alerts');

export async function claimIssue(id: number): Promise<Issue> {
  const res = await fetch(`/api/alerts/${id}/acknowledge`, { method: 'POST', headers: requestHeaders() });
  await requireOk(res);
  return ((await res.json()) as { alert: Issue }).alert;
}

export interface Signal {
  id: number;
  ts: number;
  kind: string;
  source: string;
  roomId: string | null;
  subject: string | null;
  severity: string | null;
  trust: 'local' | 'authenticated' | 'unauthenticated';
  summary: string | null;
  data: Record<string, unknown> | null;
  cause: { rule: string | null; depth: number } | null;
}

export const getSignals = (opts: { kind?: string; roomId?: string; before?: number; limit?: number } = {}) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(opts)) if (v != null && v !== '') q.set(k, String(v));
  return getJson<{ signals: Signal[] }>(`/api/signals?${q}`);
};

export interface MonitoringRule {
  id: string;
  name: string;
  match: { kind: string };
  condition?: { for?: number };
  resolveOn?: { kind: string };
  actions: Array<{ type: string; severity?: string; notify?: string; escalate?: { during: string; severity: string; notify?: string } }>;
}

export interface MonitoringRoom {
  id: string;
  name: string;
  site: string | null;
  /** Why its devices are being checked now, or null if nothing is checking. */
  watching: 'show' | 'service' | 'screen' | null;
  lastChecked: number | null;
  integrations: Array<{ id: string; label: string; state: 'ok' | 'down' | 'unknown' | 'mock' }> | null;
}

export interface MonitoringOverview {
  slack: { configured: boolean };
  rooms: MonitoringRoom[];
  rules: MonitoringRule[];
}

export const getMonitoring = () => getJson<MonitoringOverview>('/api/monitoring');

export async function sendMonitoringTest(): Promise<void> {
  const res = await fetch('/api/monitoring/test', { method: 'POST', headers: requestHeaders() });
  await requireOk(res);
}

// ── Planning Center Services ──────────────────────────────────────────────────

export interface PlanTime {
  id: string;
  name: string | null;
  startsAt: string | null;
  endsAt: string | null;
  type: string | null;
}

export interface PlanItem {
  id: string;
  sequence: number | null;
  title: string;
  type: string | null;
  length: number | null;
  key: string | null; // song key, e.g. "D"
  leader: string | null; // from the item's "Leader" note
  description: string | null;
}

export interface PlanTeamMember { id: string; name: string; position: string; teamId: string | null; teamName: string; status: string | null; photoUrl: string | null; }

export interface ServicePlan {
  id: string;
  serviceTypeId: string;
  serviceTypeName: string;
  title: string;
  seriesTitle: string | null;
  dates: string | null;
  sortDate: string | null;
  times: PlanTime[];
  items: PlanItem[];
  teamMembers?: PlanTeamMember[];
  _mock?: boolean;
}

export interface RoomService {
  configured: boolean;
  live: boolean;
  plans: ServicePlan[];
  error?: string;
}

export interface ServicesOverview {
  live: boolean;
  services: {
    roomId: string;
    roomName: string;
    serviceType: string;
    next: ServicePlan | null;
    error?: string;
  }[];
}

export const getRoomService = (id: string) =>
  getJson<RoomService>(`/api/rooms/${encodeURIComponent(id)}/service`);

export const getRoomPlan = (id: string, planId: string) =>
  getJson<{ live: boolean; plan: ServicePlan }>(
    `/api/rooms/${encodeURIComponent(id)}/plan/${encodeURIComponent(planId)}`,
  );

// ── Event Detail (times + notes + startup checklist for one event) ────────────

export interface PlanNote {
  category: string | null;
  content: string;
}

export interface ChecklistItem {
  id: string;
  label: string;
  action: { type: 'mode'; mode: string } | null;
  done: boolean;
  doneAt: number | null;
}

/** An event's own automation record. The start pair, endItemId and
 *  servicesLiveFromProPresenter are each OPTIONAL: absent means the event
 *  inherits its service type default (#58); present, null included, overrides
 *  it. */
export interface ShowConfig {
  startItemId?: string | null; // PP lands on this PC item → show autostarts
  /** Each service time starts on the clock instead. Excludes startItemId. */
  startAtScheduledTime?: boolean;
  endItemId?: string | null; // last slide of this PC item → show auto-completes
  map: Record<string, { ppIndex: number; ppName: string | null } | { disabled: true } | null>;
  /** YouTube broadcast per SERVICE TIME, tri-state. Key ABSENT = auto (record
   *  whatever is live); `null` = not streamed (record nothing, don't look);
   *  a string = pinned to that broadcast. A channel pre-creates one broadcast
   *  per service, so 8:00 and 9:30 are different videos on one plan. */
  videos: Record<string, string | null>;
  /** The show drives Planning Center Services LIVE: control is taken when the
   *  show starts, moved forward with each item, and released when it ends. */
  servicesLiveFromProPresenter?: boolean;
}

/** A live or scheduled broadcast on the room's channel, for the pin picker. */
export interface YouTubeBroadcast {
  videoId: string;
  title: string;
  scheduledStart: string | null;
  actualStart: string | null;
  live: boolean;
}

export const getYouTubeBroadcasts = (roomId: string) =>
  getJson<{ configured: boolean; broadcasts: YouTubeBroadcast[]; error?: string }>(
    `/api/rooms/${encodeURIComponent(roomId)}/youtube/broadcasts`,
  );

export interface PpPlaylist {
  playlistName: string | null;
  matched: boolean; // true = this is the plan's own playlist, not just PP's active one
  items: { index: number; name: string; type: string }[];
}

export interface EventDetail {
  live: boolean;
  plan: ServicePlan;
  detail: { artwork: string | null; notes: PlanNote[] };
  checklist: ChecklistItem[];
  showConfig: ShowConfig | null;
  /** What this event inherits where it sets nothing itself (#58). */
  automationDefault?: AutomationDefault | null;
}

/** Show automation saved once per (room, service type), #58. Items are named
 *  by title, because Planning Center gives each week's plan new item ids. */
export interface AutomationDefault {
  startItemTitle: string | null;
  startAtScheduledTime: boolean;
  endItemTitle: string | null;
  servicesLiveFromProPresenter: boolean;
}

export async function saveAutomationDefault(
  roomId: string,
  serviceTypeId: string,
  def: AutomationDefault,
): Promise<AutomationDefault> {
  const res = await fetch(
    `/api/rooms/${encodeURIComponent(roomId)}/automation-defaults/${encodeURIComponent(serviceTypeId)}`,
    { method: 'PUT', headers: { 'Content-Type': 'application/json', ...requestHeaders() }, body: JSON.stringify(def) },
  );
  await requireOk(res);
  return ((await res.json()) as { automationDefault: AutomationDefault }).automationDefault;
}

export async function clearAutomationDefault(roomId: string, serviceTypeId: string): Promise<void> {
  const res = await fetch(
    `/api/rooms/${encodeURIComponent(roomId)}/automation-defaults/${encodeURIComponent(serviceTypeId)}`,
    { method: 'DELETE', headers: requestHeaders() },
  );
  await requireOk(res);
}

export const getEventDetail = (id: string, planId: string) =>
  getJson<EventDetail>(
    `/api/rooms/${encodeURIComponent(id)}/event/${encodeURIComponent(planId)}`,
  );

export async function saveShowConfig(
  id: string,
  planId: string,
  config: ShowConfig,
): Promise<ShowConfig> {
  const res = await fetch(
    `/api/rooms/${encodeURIComponent(id)}/event/${encodeURIComponent(planId)}/show-config`,
    { method: 'PUT', headers: { 'Content-Type': 'application/json', ...requestHeaders() }, body: JSON.stringify(config) },
  );
  await requireOk(res);
  return ((await res.json()) as { showConfig: ShowConfig }).showConfig;
}

export async function clearShowConfig(id: string, planId: string): Promise<void> {
  const res = await fetch(
    `/api/rooms/${encodeURIComponent(id)}/event/${encodeURIComponent(planId)}/show-config`,
    { method: 'DELETE', headers: requestHeaders() },
  );
  await requireOk(res);
}

export const getPpPlaylist = (id: string, planId: string) =>
  getJson<{ playlist: PpPlaylist | null }>(
    `/api/rooms/${encodeURIComponent(id)}/event/${encodeURIComponent(planId)}/pp-playlist`,
  );

export const setChecklistItem = (id: string, planId: string, itemId: string, done: boolean) =>
  postJson<{ checklist: ChecklistItem[] }>(
    `/api/rooms/${encodeURIComponent(id)}/event/${encodeURIComponent(planId)}/checklist/${encodeURIComponent(itemId)}`,
    { done },
  );

export interface ReportItem {
  itemName: string;
  plannedLength: number | null;
  actualSeconds: number;
  delta: number | null;
  ongoing: boolean;
  /** Loudness during this individual Planning Center item. */
  spl?: SplReport | null;
}

export interface SplReport {
  count: number;
  leq: number | null; // energy-averaged dB over the captured window
  peak: number | null;
  from: number;
  to: number;
  target: number | null; // room's dB goal (e.g. 90)
  limit: number | null; // do-not-exceed (e.g. 95)
  ca?: { avg: number | null; max: number | null } | null; // when captured
}

export interface TimingReport {
  items: ReportItem[];
  totals: { planned: number; actual: number; delta: number };
  startedAt?: number | null;
  completedAt?: number | null;
  spl?: SplReport | null;
  stream?: StreamReport | null;
  /** Issues that overlapped this service in this room (#47). */
  issues?: ServiceIssue[];
  /** Server withheld the analysis: reports.view required. Timestamps still
   *  come through so Run of Show can show a finished service. */
  restricted?: boolean;
}

/** YouTube Live viewership for one service. `series` is the thinned curve —
 *  present only while the raw samples survive retention; the KPIs outlive it. */
export interface StreamReport {
  count: number;
  peak: number;
  avg: number;
  from: number;
  to: number;
  series?: { ts: number; viewers: number }[];
}

export const getReport = (id: string, planId: string, timeId?: string | null) =>
  getJson<TimingReport>(
    `/api/rooms/${encodeURIComponent(id)}/plan/${encodeURIComponent(planId)}/report` +
      (timeId ? `?time=${encodeURIComponent(timeId)}` : ''),
  );

// ── Show session (server-coordinated Run of Show) ─────────────────────────────

export interface ShowCurrent {
  itemId: string | null;
  itemIndex: number | null;
  itemName: string | null;
  startedAt?: number | null;
  slideIndex: number | null;
  slideCount: number | null;
}

export interface PpTimer {
  uuid: string | null;
  name: string;
  state: string; // 'running' | 'stopped' | …
  remainingSeconds: number | null;
  targetSecondsOfDay: number | null; // seconds since midnight, or null
  countsDownToTime: boolean;
}

// C-A ratio (C-weighted minus A-weighted level, dB): how much low-frequency
// energy rides under the mix. lo/hi = the target band configured in the
// analyzer app. Only present when the analysis source provides it (RTA).
export interface CaState {
  current: number;
  avg: number | null; // running mean — only while a show is live
  max: number | null; // show max — only while a show is live
  lo: number | null;
  hi: number | null;
}

export interface SplState {
  current: number; // latest sample, dB
  avg: number | null; // running Leq — only while a show is live
  peak: number | null; // show peak — only while a show is live
  target: number | null;
  limit: number | null;
  readings?: Record<string, number> | null;
  ca?: CaState | null;
}

/** Live normalized spectrum from an analysis provider. This is intentionally
 * transient: RTA history belongs to the analyzer, not the show report. */
export interface RtaState {
  provider: 'prodmesh-rta' | 'smaart' | 'open-sound-meter';
  source: string;
  connected: boolean;
  points: Array<{ hz: number; db: number; peak?: number }>;
  metrics: { fast: number | null; slow: number | null; leq: number | null; weighting: string | null; mode?: 'acoustic' | 'program'; calibration: number | null } | null;
  updatedAt: number;
}

/** Live YouTube viewers. `current` is null when nothing is broadcasting or the
 *  broadcaster hid the counter — never 0, which would be a number people read. */
export interface StreamState {
  current: number | null;
  peak: number | null; // show peak — only while a show is live
  avg: number | null;  // show average — only while a show is live
  live: boolean;
  title?: string | null;
}

/**
 * One integration's dot on the room-health topic.
 *
 * Deliberately thin. The server probes the same way the config chips do, but
 * publishes only which integration and whether it works — no host, port,
 * version banner or error text, because this topic is readable by an
 * unauthenticated screen and those turn "ProPresenter is down" into a map of
 * the building. The detail stays on the config page and in Admin → Logs.
 */
export interface IntegrationHealth {
  id: 'planningCenter' | 'proPresenter' | 'companion' | 'analysis' | 'youtube';
  label: string;
  /** `mock` = simulated on purpose. `unknown` = configured, not contacted yet. */
  state: 'ok' | 'down' | 'mock' | 'unknown';
}

/** Only the integrations this room has configured — an unconfigured one is
 *  absent, not a permanent grey dot. */
export interface RoomHealth {
  at: number;
  integrations: IntegrationHealth[];
}

/**
 * A video playing on ProPresenter's media transport, or null.
 *
 * Only ever present while it is actually MOVING. ProPresenter keeps a stopped
 * video's name and duration indefinitely and freezes its position, so "there
 * is a video loaded" is a state that never ends — see INTEGRATION-NOTES.
 * Paused is indistinguishable from stopped, so both arrive here as null.
 */
export interface VideoState {
  name: string | null;
  /** Seconds, floats. Clamped to duration. */
  seconds: number | null;
  duration: number;
  audioOnly: boolean;
}

/**
 * One line of transcript, normalised across caption sources — an integer
 * channel on one, a UUID on the other, both arriving here as strings.
 */
export interface CaptionLine {
  /** Stable for one utterance, so a settled line replaces its live one. */
  id: string;
  ch: string;
  /** Only some sources denormalise it onto the line; prefer the roster. */
  name?: string | null;
  text: string;
  /** Still being spoken. Also what makes a speaker "talking" — the engine
   *  finalises on silence, so this clears itself. */
  live: boolean;
  at: number;
}

/**
 * One cue of the song ProPresenter has open, in the order it is PLAYED —
 * a section repeated four times is four entries here, because the whole point
 * is knowing which of the four you are in.
 */
export interface LyricSlide {
  /** May be empty: a "Blank" or "Clear Background" cue is an instrumental
   *  beat, and dropping it would make the scroll look stuck. */
  text: string;
  /** The ProPresenter group name — "Verse 1", "Chorus 1", "Tag 1". */
  section: string;
  /** That group's colour, assigned by the operator in ProPresenter. Ours would
   *  disagree with the presentation everyone else in the room is looking at. */
  color: string | null;
  /** The operator's slide note, when there is one — "push in", "piano". */
  note: string | null;
  /** Position within a run of back-to-back plays of the same section, e.g.
   *  {at: 2, of: 4}. Null when the section is played once here. */
  rep: { at: number; of: number } | null;
}

/** Arrangement-expanded ProPresenter position, independent of a show.
 * Null topic value means no usable position, including a confirmed outage. */
export interface RoomSlidePosition {
  index: number;
  count: number;
}

export interface RoomLyrics {
  /** Presentation name. Null when ProPresenter has nothing open. */
  name: string | null;
  slides: LyricSlide[];
  /** Index into `slides`, or null when the position is unknown. */
  index: number | null;
}

export interface RoomCaptions {
  /** The caption app is connected. False also covers "not configured". */
  up: boolean;
  channels: { ch: string; name: string; color: string | null }[];
  /** Bounded rolling window, oldest first. */
  lines: CaptionLine[];
}

export interface ShowState {
  active: boolean;
  roomId?: string;
  planId?: string;
  timeId?: string;
  startedAt?: number;
  follow?: boolean;
  ppConnected?: boolean | null;
  servicesLive?: { state: string; itemId?: string | null; error?: string | null } | null;
  current?: ShowCurrent;
  timer?: PpTimer | null;
  spl?: SplState | null;
  stream?: StreamState | null;
}

export const getShow = (roomId: string) =>
  getJson<ShowState>(`/api/rooms/${encodeURIComponent(roomId)}/show`);

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify(body),
  });
  await requireOk(res);
  return res.json() as Promise<T>;
}

export const startShow = (
  roomId: string,
  planId: string,
  timeId: string,
  opts?: { rehearsal?: boolean },
) =>
  postJson<ShowState>(`/api/rooms/${encodeURIComponent(roomId)}/show/start`, {
    planId,
    timeId,
    ...(opts?.rehearsal ? { rehearsal: true } : {}),
  });

export const endShow = (roomId: string) =>
  postJson<ShowState>(`/api/rooms/${encodeURIComponent(roomId)}/show/end`, {});

export const setShowCurrent = (roomId: string, body: { itemId?: string; follow?: boolean }) =>
  postJson<ShowState>(`/api/rooms/${encodeURIComponent(roomId)}/show/current`, body);

/**
 * Download a backup. Deliberately goes through fetch + a blob rather than a
 * plain <a href>: the request needs the auth header, and an anchor cannot
 * carry one — a bare link would 401 and look like a broken button.
 */
export async function downloadBackup(history: boolean): Promise<void> {
  const res = await fetch(`/api/system/backup${history ? '?history=1' : ''}`, {
    headers: requestHeaders(),
  });
  await requireOk(res);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `prodmesh-backup-${new Date().toISOString().slice(0, 10)}.pmbak`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export interface RestoreResult {
  files: number;
  history: boolean;
  from: string | null;
  createdAt: number | null;
  restart: string;
}

/** Restore, which the server allows only while no admin PIN exists. */
export async function restoreBackup(file: File): Promise<RestoreResult> {
  const res = await fetch('/api/setup/restore', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: file,
  });
  if (!res.ok) {
    // Read the body ONCE — a second res.json() throws on a consumed stream and
    // would replace the server's actual explanation with a parse error.
    const body = await res.json().catch(() => null);
    throw new Error(body?.message ?? body?.error ?? 'That backup could not be restored.');
  }
  return res.json();
}

export const getServicesOverview = () => getJson<ServicesOverview>('/api/services');

// ── Views (dashboards & displays) ────────────────────────────────────────────

export interface ViewPlacement {
  id: string;
  /** A plain string, NOT WidgetType: a view written by a newer build may name
   *  a widget this one has never heard of, and the renderer holds the slot
   *  rather than dropping it and reflowing the grid. */
  type: string;
  x: number;
  y: number;
  w: number;
  h: number;
  config: WidgetConfigJson;
}

/** Mirrors the server's per-placement config — the same shape as WidgetConfig. */
export interface WidgetConfigJson {
  hideHeader?: boolean;
  rows?: CompanionVariableRow[];
  /** Companion widget: how often its variables are read, from the menu the
   *  server allows (1000, 2000, 4000, 10000). Absent means the 4s default. */
  refreshMs?: number;
  planId?: string;
  timeId?: string;
  slideControls?: boolean;
  keyboardControls?: boolean;
  followActive?: boolean;
  slideMode?: 'image' | 'text';
  slideSize?: number;
  slides?: 'current' | 'next' | 'both';
  target?: number;
  limit?: number;
  metric?: string;
  weighting?: 'A' | 'B' | 'C' | 'Z';
  response?: 'Fast' | 'Slow';
  sourceRoomId?: string;
  autoplay?: boolean;
  muted?: boolean;
  playerControls?: boolean;
  destinationLinks?: boolean;
  videoPreview?: boolean;
  obsPreview?: boolean;
  obsDetails?: boolean;
  aspectRatio?: '16:9' | '4:3' | '1:1';
}

export interface ViewSummary {
  id: string;
  roomId: string;
  kind: 'dashboard' | 'display';
  name: string;
  slug: string;
  columns: number;
  maxRows: number | null;
  /** Magnification for a display seen from across a room. 1 = actual size. */
  scale: number;
  position: number;
  createdAt: number;
  updatedAt: number;
}

/** A view with its layout. The index endpoint omits `widgets`. */
export interface View extends ViewSummary {
  widgets: ViewPlacement[];
}

export const getViews = (roomId: string) =>
  getJson<{ views: ViewSummary[] }>(`/api/rooms/${encodeURIComponent(roomId)}/views`);

/** Resolves a slug OR an id, so renaming a view cannot orphan a screen. */
export const getView = (roomId: string, key: string) =>
  getJson<{ view: View }>(
    `/api/rooms/${encodeURIComponent(roomId)}/views/${encodeURIComponent(key)}`,
  );

export const createView = (
  roomId: string,
  input: { kind: 'dashboard' | 'display'; name: string; slug: string },
) => postJson<{ view: View }>(`/api/rooms/${encodeURIComponent(roomId)}/views`, input);

export async function saveView(
  viewId: string,
  input: { name: string; slug: string; scale?: number; widgets: Omit<ViewPlacement, 'id'>[] },
): Promise<View> {
  const res = await fetch(`/api/views/${encodeURIComponent(viewId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...requestHeaders() },
    body: JSON.stringify(input),
  });
  await requireOk(res);
  return ((await res.json()) as { view: View }).view;
}

export async function deleteView(viewId: string): Promise<void> {
  const res = await fetch(`/api/views/${encodeURIComponent(viewId)}`, {
    method: 'DELETE',
    headers: requestHeaders(),
  });
  await requireOk(res);
}

// ── History (Analytics) ──────────────────────────────────────────────────────

export interface HistoryShow {
  instanceId: string;
  roomId: string | null;
  roomName: string | null;
  site: string | null;
  planId: string | null;
  timeId: string | null;
  planTitle: string | null;
  serviceTypeName: string | null;
  dates: string | null;
  timeName: string | null;
  timeStartsAt: string | null;
  startedAt: number | null;
  completedAt: number | null;
  itemCount: number;
  totals: { planned: number; actual: number; delta: number };
  spl: SplReport | null;
  /** True for practice runs (timeId `rehearsal-*`) — excluded from real-service metrics. */
  rehearsal: boolean;
}

export const getHistory = () => getJson<{ shows: HistoryShow[] }>('/api/history');

/** Erase a recorded run (timing + loudness). Irreversible; requires history.delete. */
export async function deleteHistoryShow(instanceId: string): Promise<void> {
  const res = await fetch(`/api/history/${encodeURIComponent(instanceId)}`, {
    method: 'DELETE',
    headers: requestHeaders(),
  });
  await requireOk(res);
}

// ── Planning Center Calendar (room bookings) ─────────────────────────────────

export interface CalendarEvent {
  id: string;
  eventId: string | null;
  name: string;
  startsAt: string;
  endsAt: string | null;
  allDay: boolean;
  location: string | null;
  approval: string | null; // 'A' approved · 'P' pending · 'R' rejected
  /** Rooms as Calendar names them, for a booking no dashboard room matches. */
  booked?: string[];
  roomIds: string[]; // matched against the live rooms map; [] = unmapped
  /** Services types the Calendar event is connected to. */
  serviceTypeIds?: string[];
  /** The show page for this occurrence's Services plan, when one can open it. */
  show?: { roomId: string; planId: string } | null;
}

export interface CalendarRange {
  live: boolean;
  /** Why we're not live: 'no-token' | 'not-granted' (Calendar not enabled for the PAT). */
  reason?: string;
  start: string;
  end: string;
  events: CalendarEvent[];
}

export const getCalendar = (start: string, end: string) =>
  getJson<CalendarRange>(
    `/api/calendar?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`,
  );

export const getAbout = () => getJson<{ name: string; version: string }>('/api/about');

// ── Assistance requests (the Lowe's aisle button) ────────────────────────────

export interface AssistanceState {
  active: boolean;
  requestedAt?: number;
  userName?: string | null;
  /** The reported problem, relayed to Slack so the right person responds. */
  message?: string | null;
  /** Set when a tech 👀-reacted the Slack message: they've seen it and are coming. */
  ack?: { name: string | null; at: number } | null;
}

export const getAssistance = () => getJson<AssistanceState>('/api/assistance');

export const requestAssistance = (message?: string) =>
  postJson<AssistanceState>('/api/assistance', message ? { message } : {});

export async function dismissAssistance(): Promise<void> {
  const res = await fetch('/api/assistance', { method: 'DELETE', headers: requestHeaders() });
  await requireOk(res);
}

export const triggerUpdate = () =>
  fetch('/api/system/update', { method: 'POST', headers: requestHeaders() }).then((r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  });
