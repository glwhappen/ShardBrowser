import { test } from "node:test";
import assert from "node:assert/strict";
import type { Grant, GrantScope, TeamAction } from "../model/types.ts";
import { reconcileGrantEdits } from "./grantEdits.ts";

const team: GrantScope = { kind: "team" };
const folder = (name: string): GrantScope => ({ kind: "folder", name });
const profile = (id: string): GrantScope => ({ kind: "profile", id });
const rule = (scope: GrantScope, action: TeamAction, allow = true): Grant => ({ scope, action, allow });
const available = () => true;
const missing = () => false;

test("independent additions and removals survive on both sides", () => {
  const common = rule(team, "see");
  const localRemoval = rule(folder("Ads"), "delete");
  const serverRemoval = rule(profile("p1"), "cookies", false);
  const localAddition = rule(team, "edit");
  const serverAddition = rule(folder("Shops"), "start", false);

  assert.deepEqual(reconcileGrantEdits(
    [common, localRemoval, serverRemoval],
    [common, serverRemoval, localAddition],
    [common, localRemoval, serverAddition],
    available,
  ), { grants: [common, serverAddition, localAddition], conflicts: [] });
});

test("the same outcome needs no choice, including a refusal or a rule both removed", () => {
  const target = profile("p1");
  const allowed = rule(target, "start");
  const refused = rule(target, "start", false);
  const removed = rule(target, "delete");

  assert.deepEqual(reconcileGrantEdits(
    [allowed, removed], [allowed, refused], [refused, allowed], missing,
  ), { grants: [refused], conflicts: [] });
});

test("different choices for the same cell remain unresolved with the server value proposed", () => {
  const ads = folder("Ads");
  const base = [rule(ads, "see"), rule(ads, "edit", false)];
  const draft = [rule(ads, "edit"), rule(ads, "start", false)];
  const latest = [rule(ads, "see", false), rule(ads, "start")];

  assert.deepEqual(reconcileGrantEdits(base, draft, latest, available), {
    grants: latest,
    conflicts: [
      { scope: ads, action: "see", mine: null, server: "refuse", canKeepMine: true },
      { scope: ads, action: "start", mine: "refuse", server: "allow", canKeepMine: true },
      { scope: ads, action: "edit", mine: "allow", server: null, canKeepMine: true },
    ],
  });
});

test("a local addition or change in a missing scope cannot be kept, but a clean removal can", () => {
  const removedScope = folder("Old name");
  const hiddenProfile = profile("p1");
  const old = rule(hiddenProfile, "delete");
  const removable = rule(hiddenProfile, "cookies");
  const unrelated = rule(hiddenProfile, "start", false);
  const kept = rule(team, "see");

  assert.deepEqual(reconcileGrantEdits(
    [old, removable, unrelated],
    [rule(hiddenProfile, "delete", false), unrelated, rule(removedScope, "start")],
    [old, removable, unrelated, kept],
    (scope) => scope.kind === "team",
  ), {
    grants: [old, unrelated, kept],
    conflicts: [
      { scope: hiddenProfile, action: "delete", mine: "refuse", server: "allow", canKeepMine: false },
      { scope: removedScope, action: "start", mine: "allow", server: null, canKeepMine: false },
    ],
  });
});

test("a conflicted removal is still an available choice for a missing scope", () => {
  const scope = profile("p1");
  const original = rule(scope, "start");
  const latest = rule(scope, "start", false);
  assert.deepEqual(reconcileGrantEdits([original], [], [latest], missing), {
    grants: [latest],
    conflicts: [{ scope, action: "start", mine: null, server: "refuse", canKeepMine: true }],
  });
});

test("the original snapshots are not changed by reconciliation", () => {
  const scope = Object.freeze(folder("Ads"));
  const before = Object.freeze(rule(scope, "edit"));
  const after = Object.freeze(rule(scope, "edit", false));
  const base = Object.freeze([before]);
  const draft = Object.freeze([before, after]);
  const latest = Object.freeze([before]);

  assert.deepEqual(reconcileGrantEdits(base, draft, latest, available), { grants: [after], conflicts: [] });
  assert.deepEqual(base, [before]);
  assert.deepEqual(draft, [before, after]);
  assert.deepEqual(latest, [before]);
});
