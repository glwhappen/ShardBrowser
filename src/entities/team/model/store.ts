import { create } from "zustand";
import { teamCall } from "./api";
import type { CreatedMember, Grant, TeamFolder, TeamMember, TeamOverview } from "./types";

type Status = "idle" | "loading" | "ready" | "error";

/// The Team page's admin overview.
/// Each change answers with what the server now holds, which replaces the row.
export const useTeamAdmin = create<{
  teamId: string | null;
  status: Status;
  error: string | null;
  overview: TeamOverview | null;
  load: (teamId: string) => Promise<TeamOverview | null>;
  createMember: (name: string) => Promise<CreatedMember>;
  setActive: (memberId: string, active: boolean) => Promise<void>;
  removeMember: (memberId: string) => Promise<void>;
  reissue: (memberId: string) => Promise<string>;
  /** Writes a member's whole rule list; answers what the server now holds. */
  saveGrants: (memberId: string, grants: Grant[], baseGrants: Grant[]) => Promise<Grant[]>;
  rename: (name: string) => Promise<void>;
  createFolder: (name: string, color: string) => Promise<void>;
  /** Rename first, then the color if one is given; `renamed` hears the new
   *  name at once, so a retry after a refused color starts from it. */
  editFolder: (name: string, next: string, color: string | null, renamed?: (now: string) => void) => Promise<void>;
  deleteFolder: (name: string) => Promise<void>;
}>((set, get) => {
  // Only the last read lands, and a change made meanwhile outdates it: an
  // overview read before an add must not put the list back without it.
  let seq = 0;
  const patch = (teamId: string, fn: (o: TeamOverview) => TeamOverview) => {
    const current = get();
    if (current.teamId !== teamId || !current.overview) return;
    seq++;
    set({ overview: fn(current.overview), status: current.status === "loading" ? "ready" : current.status });
  };
  const putMember = (m: TeamMember) => (o: TeamOverview) => ({ ...o, members: o.members.map((x) => (x.id === m.id ? m : x)) });
  // The rules that name a folder follow its new name, and go with it.
  const mapRules = (o: TeamOverview, fn: (g: Grant) => Grant | null) => o.grants && Object.fromEntries(
    Object.entries(o.grants).map(([m, gs]) => [m, gs.flatMap((g) => fn(g) ?? [])]),
  );
  const putFolder = (old: string, f: TeamFolder) => (o: TeamOverview) => ({
    ...o,
    folders: o.folders.map((x) => (x.name === old ? f : x)),
    profiles: o.profiles.map((p) => (p.folder === old ? { ...p, folder: f.name } : p)),
    grants: old === f.name ? o.grants : mapRules(o, (g) => (g.scope.kind === "folder" && g.scope.name === old ? { ...g, scope: { kind: "folder", name: f.name } } : g)),
  });

  let latestRead = 0;
  let pendingRead = 0;
  const beginWrite = () => {
    const teamId = get().teamId;
    if (!teamId) throw new Error("no team");
    const readBeforeWrite = latestRead;
    const wasReading = pendingRead !== 0;
    const apply = (fn: (overview: TeamOverview) => TeamOverview) => {
      patch(teamId, fn);
      // A read may have included another admin's change. Fetch both writes
      // again once this write has answered, regardless of which reply won.
      if (!wasReading && readBeforeWrite === latestRead) return;
      const current = get();
      if (current.teamId === teamId) void current.load(teamId);
    };
    return { teamId, patch: apply };
  };

  return {
    teamId: null,
    status: "idle",
    error: null,
    overview: null,
    load: async (teamId) => {
      const mine = ++seq;
      latestRead = pendingRead = mine;
      const current = get();
      const overview = current.teamId === teamId ? current.overview : null;
      set({ teamId, overview, status: overview ? "ready" : "loading", error: null });
      try {
        const overview = await teamCall("team_admin_overview", { teamId });
        if (mine !== seq) return null;
        set({ overview, status: "ready" });
        return overview;
      } catch (e) {
        if (mine === seq) set({ status: overview ? "ready" : "error", error: String(e) });
        return null;
      } finally {
        if (pendingRead === mine) pendingRead = 0;
      }
    },
    createMember: async (name) => {
      const { teamId, patch } = beginWrite();
      const r = await teamCall("team_admin_member_create", { teamId, name });
      // A background read may already include the newly created row.
      if (!get().overview?.members.some((m) => m.id === r.member.id)) {
        patch((o) => ({
          ...o,
          members: [...o.members, r.member],
          grants: o.grants ? { ...o.grants, [r.member.id]: [] } : o.grants,
        }));
      }
      return r;
    },
    setActive: async (memberId, active) => {
      const { teamId, patch } = beginWrite();
      const m = await teamCall("team_admin_member_set_active", { teamId, memberId, active });
      patch(putMember(m));
    },
    removeMember: async (memberId) => {
      const { teamId, patch } = beginWrite();
      await teamCall("team_admin_member_delete", { teamId, memberId });
      patch((o) => ({ ...o, members: o.members.filter((m) => m.id !== memberId) }));
    },
    reissue: async (memberId) => {
      const { teamId, patch } = beginWrite();
      const r = await teamCall("team_admin_member_reissue", { teamId, memberId });
      // Their row as the server now has it: invited again, until the new invite is used.
      patch(putMember(r.member));
      return r.invite;
    },
    saveGrants: async (memberId, grants, baseGrants) => {
      const { teamId, patch } = beginWrite();
      const saved = await teamCall("team_admin_set_grants", { teamId, memberId, grants, baseGrants });
      patch((o) => ({ ...o, grants: { ...o.grants, [memberId]: saved } }));
      return saved;
    },
    rename: async (name) => {
      const { teamId, patch } = beginWrite();
      const team = await teamCall("team_admin_rename", { teamId, name });
      patch((o) => ({ ...o, team }));
    },
    createFolder: async (name, color) => {
      const { teamId, patch } = beginWrite();
      const f = await teamCall("team_admin_folder_create", { teamId, name, color });
      if (!get().overview?.folders.some((folder) => folder.name === f.name)) {
        patch((o) => ({ ...o, folders: [...o.folders, f] }));
      }
    },
    editFolder: async (name, next, color, renamed) => {
      const { teamId, patch } = beginWrite();
      let now = name;
      // The rename first: a taken name is the likely refusal, and leaves nothing half-done.
      if (next !== name) {
        const f = await teamCall("team_admin_folder_rename", { teamId, name, next });
        patch(putFolder(name, f));
        now = f.name;
        renamed?.(now);
      }
      if (color !== null) {
        const f = await teamCall("team_admin_folder_color", { teamId, name: now, color });
        patch(putFolder(now, f));
      }
    },
    deleteFolder: async (name) => {
      const { teamId, patch } = beginWrite();
      await teamCall("team_admin_folder_delete", { teamId, name });
      patch((o) => ({
        ...o,
        folders: o.folders.filter((f) => f.name !== name),
        grants: mapRules(o, (g) => (g.scope.kind === "folder" && g.scope.name === name ? null : g)),
      }));
    },
  };
});
