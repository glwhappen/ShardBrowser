import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Button, DialogModal, SegmentControl, Select } from "@proxyshard/shardx-ui-kit";
import { LockedIcon } from "../../../shared/icons";
import { useT } from "../../../shared/i18n";
import { TEAM_REFUSALS } from "../../../shared/api/teamRefusals";
import { rawError } from "../../../shared/lib/errors";
import { refocusIfLost } from "../../../shared/lib/focus";
import { toast } from "../../../shared/model/toast";
import { LoadError, LoadingRows } from "../../../shared/ui/ListStates";
import {
  PRESET_IDS, RightsGrid, TEAM_ACTIONS, TeamFolderGlyph, actionName, applyPreset, presetOf, reconcileGrantEdits, sameGrants, scopeKey, setCell, sortGrants, teamCall, teamError, useTeamAdmin,
  type Cell, type Grant, type GrantEditConflict, type GrantScope, type Preset, type RightsRow, type TeamMember, type TeamOverview,
} from "../../../entities/team";

function scopeAvailable(scope: GrantScope, overview: TeamOverview | null): boolean {
  if (scope.kind === "team") return true;
  if (scope.kind === "folder") return scope.name === "" || !!overview?.folders.some((f) => f.name === scope.name);
  return !!overview?.profiles.some((p) => p.id === scope.id);
}

/// One member's rights, edited as a grid and saved as one list. The presets
/// fill the row in hand; the line under the grid says what wins.
export function RightsDialog({ member, open, onClose }: { member: TeamMember; open: boolean; onClose: () => void }) {
  const t = useT();
  const teamId = useTeamAdmin((s) => s.teamId);
  const overview = useTeamAdmin((s) => s.overview);
  const loadOverview = useTeamAdmin((s) => s.load);
  const saveGrants = useTeamAdmin((s) => s.saveGrants);
  const [loaded, setLoaded] = useState<Grant[] | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [draft, setDraft] = useState<Grant[]>([]);
  // Profiles given a row in this session, before any rule is set on them.
  const [added, setAdded] = useState<string[]>([]);
  const [selected, setSelected] = useState("team");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [choices, setChoices] = useState<GrantEditConflict[]>([]);
  const [reviewed, setReviewed] = useState(false);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const choiceList = useRef<HTMLDivElement>(null);
  const presetsId = useId();

  // Only the last read lands: an earlier one (the dev double mount, a Retry)
  // must never put back rules over cells already changed.
  const req = useRef(0);
  const load = () => {
    if (!teamId) return;
    const mine = ++req.current;
    setLoadErr(null);
    teamCall("team_admin_grants", { teamId, memberId: member.id })
      .then((g) => { if (mine === req.current) { setLoaded(g); setDraft(g); } })
      .catch((e) => { if (mine === req.current) setLoadErr(teamError(e)); });
  };
  useEffect(() => {
    load();
    return () => { req.current++; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on open
  }, []);

  const resolving = choices.length > 0;
  const dirty = resolving || (loaded !== null && !sameGrants(draft, loaded));
  const folders = overview?.folders ?? [];
  const profiles = overview?.profiles ?? [];

  const rows = useMemo((): RightsRow[] => {
    const out: RightsRow[] = [{ scope: { kind: "team" }, label: t("team.wholeTeam"), target: {} }];
    const folderNames = folders.map((f) => f.name);
    // A rule may name a folder the list no longer has: it still shows, to be cleared.
    for (const g of draft) if (g.scope.kind === "folder" && g.scope.name !== "" && !folderNames.includes(g.scope.name)) folderNames.push(g.scope.name);
    for (const name of folderNames) {
      const f = folders.find((x) => x.name === name);
      out.push({ scope: { kind: "folder", name }, label: name, lead: <TeamFolderGlyph color={f?.color ?? ""} />, target: { folder: name } });
    }
    // The profiles in no folder are one place too, as team-model's folder("") rule.
    if (profiles.some((p) => p.folder === "") || draft.some((g) => g.scope.kind === "folder" && g.scope.name === "")) {
      out.push({ scope: { kind: "folder", name: "" }, label: t("team.noFolder"), lead: <TeamFolderGlyph color="" />, target: { folder: "" } });
    }
    const ids: string[] = [];
    for (const g of draft) if (g.scope.kind === "profile" && !ids.includes(g.scope.id)) ids.push(g.scope.id);
    for (const id of added) if (!ids.includes(id)) ids.push(id);
    for (const id of ids) {
      const p = profiles.find((x) => x.id === id);
      out.push({
        scope: { kind: "profile", id },
        label: p?.name ?? id,
        hint: p ? p.folder || t("team.noFolder") : undefined,
        target: p ? { profileId: id, folder: p.folder } : null,
        removable: true,
      });
    }
    return out;
  }, [draft, added, folders, profiles, t]);

  const shownIds = new Set(rows.flatMap((r) => (r.scope.kind === "profile" ? [r.scope.id] : [])));
  const pickable = profiles.filter((p) => !shownIds.has(p.id));
  const row = rows.find((r) => scopeKey(r.scope) === selected) ?? rows[0];
  const preset = presetOf(draft, row.scope);
  const presetName = (p: Preset) =>
    p === "none" ? t("team.presetNone") : p === "view" ? t("team.presetView") : p === "run" ? t("team.presetRun") : p === "edit" ? t("team.presetEdit") : t("team.presetFull");

  const save = async () => {
    if (!teamId || loaded === null || busy || conflict || resolving) return;
    if (!dirty) { onClose(); return; }
    setBusy(true);
    setErr(null);
    try {
      const saved = await saveGrants(member.id, sortGrants(draft, TEAM_ACTIONS), loaded);
      setLoaded(saved);
      setDraft(saved);
      toast.saved(t("team.rightsSaved", { name: member.name }));
      onClose();
    } catch (e) {
      const refusal = rawError(e);
      if (refusal === TEAM_REFUSALS.grantsChanged) setConflict(true);
      else setErr(refusal === TEAM_REFUSALS.grantsCheckUnsupported ? t("team.rightsUpdateServer") : teamError(e));
    } finally {
      setBusy(false);
    }
  };

  const reload = async (mode: "review" | "discard") => {
    if (!teamId || !loaded || busy) return;
    const mine = ++req.current;
    setBusy(true);
    setErr(null);
    try {
      const current = mode === "review" ? await loadOverview(teamId) : null;
      if (mine !== req.current) return;
      if (mode === "review" && !current) {
        const state = useTeamAdmin.getState();
        setErr(state.teamId === teamId && state.error ? teamError(state.error) : t("team.rightsReviewRetry"));
        return;
      }
      if (current && !current.members.some((m) => m.id === member.id)) {
        setErr(t("team.errGone"));
        return;
      }
      const latest = current?.grants?.[member.id] ?? await teamCall("team_admin_grants", { teamId, memberId: member.id });
      if (mine !== req.current) return;
      const combined = current
        ? reconcileGrantEdits(loaded, draft, latest, (scope) => scopeAvailable(scope, current))
        : { grants: latest, conflicts: [] };
      setLoaded(latest);
      setDraft(combined.grants);
      setChoices(combined.conflicts);
      setReviewed(mode === "review");
      if (current) setAdded((ids) => ids.filter((id) => current.profiles.some((p) => p.id === id)));
      else {
        setAdded([]);
        setSelected("team");
      }
      setConflict(false);
      refocusIfLost(() => choiceList.current?.querySelector("button") ?? confirmButton.current);
    } catch (e) {
      if (mine === req.current) setErr(teamError(e));
    } finally {
      if (mine === req.current) setBusy(false);
    }
  };

  const canKeepMine = (choice: GrantEditConflict) => choice.canKeepMine && (choice.mine === null || scopeAvailable(choice.scope, overview));
  const resolveChoice = (choice: GrantEditConflict, mine: boolean) => {
    if (busy || (mine && !canKeepMine(choice))) return;
    setDraft((grants) => setCell(grants, choice.scope, choice.action, mine ? choice.mine : choice.server));
    setChoices((unresolved) => unresolved.filter((candidate) => candidate !== choice));
    setErr(null);
    refocusIfLost(() => choiceList.current?.querySelector("button") ?? confirmButton.current);
  };
  const ruleWord = (cell: Cell) => cell === "allow" ? t("team.stateAllowed") : cell === "refuse" ? t("team.stateRefused") : t("team.stateNotSet");
  const placeName = (scope: GrantScope) => {
    if (scope.kind === "team") return t("team.wholeTeam");
    if (scope.kind === "folder") return scope.name || t("team.noFolder");
    return profiles.find((p) => p.id === scope.id)?.name ?? scope.id;
  };

  return (
    <DialogModal
      open={open}
      onClose={onClose}
      size="lg"
      dirty={dirty}
      icon={<LockedIcon className="size-3.5" />}
      title={t("team.rightsTitle", { name: member.name })}
      subtitle={member.active ? t("team.rightsSubtitle") : t("team.rightsSubtitleOff")}
      confirmLabel={t("team.rightsSave")}
      confirmRef={confirmButton}
      onConfirm={() => void save()}
      isLoading={busy}
      isDisabled={loaded === null || conflict || resolving}
      footerNote={conflict || resolving ? (
        <div className="flex flex-wrap items-center gap-2">
          {(conflict || err) && <span role="alert" data-rights-error className="text-error-text">{conflict && t("team.rightsConflict")}{conflict && err && " "}{err}</span>}
          {conflict && (
            <Button variant="neutral" mode="stroke" size="xsmall" disabled={busy} onClick={() => void reload("review")}>
              {t("team.rightsReviewLatest")}
            </Button>
          )}
          <Button variant="neutral" mode="stroke" size="xsmall" disabled={busy} onClick={() => void reload("discard")}>
            {t("team.rightsDiscardReload")}
          </Button>
        </div>
      ) : err ? <span role="alert" data-rights-error className="text-error-text">{err}</span>
        : reviewed && dirty ? <span role="status">{t("team.rightsReviewReady")}</span> : undefined}
    >
      <div className="flex flex-col gap-3 py-4">
        {loadErr ? (
          <LoadError what={t("team.rightsWhat")} error={loadErr} onRetry={load} headingLevel={3} />
        ) : loaded === null ? (
          <LoadingRows rows={4} rowHeight={36} />
        ) : (
          <>
            {resolving && (
              <div ref={choiceList} className="flex flex-col gap-2">
                <p className="text-secondary text-text-strong-950">{t("team.rightsResolveConflicts")}</p>
                {choices.map((choice) => {
                  const label = t("team.rightsConflictingRule", { action: actionName(t, choice.action), where: placeName(choice.scope) });
                  return (
                    <div key={`${scopeKey(choice.scope)}|${choice.action}`} role="group" aria-label={label} className="flex flex-wrap items-center gap-2">
                      <span className="text-secondary">{label}</span>
                      <Button variant="neutral" mode="stroke" size="xsmall" disabled={busy} onClick={() => resolveChoice(choice, false)}>
                        {t("team.rightsUseServer", { state: ruleWord(choice.server) })}
                      </Button>
                      {canKeepMine(choice) ? (
                        <Button variant="neutral" mode="stroke" size="xsmall" disabled={busy} onClick={() => resolveChoice(choice, true)}>
                          {t("team.rightsKeepMine", { state: ruleWord(choice.mine) })}
                        </Button>
                      ) : <span className="text-help text-text-sub-600">{t("team.rightsScopeUnavailable")}</span>}
                    </div>
                  );
                })}
              </div>
            )}
            <div data-presets className="flex flex-wrap items-center gap-2">
              <span id={presetsId} className="min-w-0 truncate text-secondary text-text-sub-600">{t("team.presetsFor", { where: row.label })}</span>
              <SegmentControl
                aria-labelledby={presetsId}
                size="xsmall"
                fit
                value={preset ?? ""}
                items={PRESET_IDS.map((p) => ({ value: p, label: presetName(p), disabled: busy || resolving }))}
                onChange={(v) => setDraft((d) => applyPreset(d, row.scope, v as Preset))}
              />
            </div>
            <RightsGrid
              editable={!busy && !resolving}
              autoFocus
              label={t("team.rightsTitle", { name: member.name })}
              rows={rows}
              grants={draft}
              selected={scopeKey(row.scope)}
              onSelectRow={(r) => setSelected(scopeKey(r.scope))}
              onChange={setDraft}
              onRemoveRow={(r) => {
                if (r.scope.kind !== "profile") return;
                const id = r.scope.id;
                setDraft((d) => d.filter((g) => !(g.scope.kind === "profile" && g.scope.id === id)));
                setAdded((a) => a.filter((x) => x !== id));
                if (selected === scopeKey(r.scope)) setSelected("team");
              }}
            />
            {pickable.length > 0 && (
              <div className="w-[260px]">
                <Select
                  size="xsmall"
                  aria-label={t("team.addProfileRule")}
                  placeholder={t("team.addProfileRule")}
                  searchPlaceholder={t("team.findProfile")}
                  isSearchable={pickable.length > 8}
                  disabled={busy || resolving}
                  value=""
                  options={pickable.map((p) => ({ value: p.id, label: p.name, hint: p.folder || undefined }))}
                  onChange={(id) => { setAdded((a) => [...a, id]); setSelected(`profile:${id}`); }}
                />
              </div>
            )}
          </>
        )}
      </div>
    </DialogModal>
  );
}
