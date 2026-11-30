import type { Grant, GrantScope, TeamAction } from "../model/types";
import { mergeGrants, scopeKey, type Cell } from "./decide.ts";

export type GrantEditConflict = {
  scope: GrantScope;
  action: TeamAction;
  mine: Cell;
  server: Cell;
  canKeepMine: boolean;
};

function byCell(grants: readonly Grant[]): Map<string, Grant> {
  return new Map(mergeGrants(grants).map((grant) => [`${scopeKey(grant.scope)}|${grant.action}`, grant]));
}

function cell(grant: Grant | undefined): Cell {
  if (!grant) return null;
  return grant.allow ? "allow" : "refuse";
}

/** Propose explicit rule edits over the latest list, leaving disputed cells at their server values. */
export function reconcileGrantEdits(
  base: readonly Grant[],
  draft: readonly Grant[],
  latest: readonly Grant[],
  scopeAvailable: (scope: GrantScope) => boolean,
): { grants: Grant[]; conflicts: GrantEditConflict[] } {
  const before = byCell(base);
  const local = byCell(draft);
  const remote = byCell(latest);
  const grants: Grant[] = [];
  const conflicts: GrantEditConflict[] = [];

  for (const [key, { scope, action }] of new Map([...remote, ...local])) {
    const original = cell(before.get(key));
    const localRule = local.get(key);
    const serverRule = remote.get(key);
    const mine = cell(localRule);
    const server = cell(serverRule);
    let chosen = serverRule;
    if (mine !== original && mine !== server) {
      const canKeepMine = mine === null || scopeAvailable(scope);
      if (!canKeepMine || server !== original) {
        conflicts.push({ scope, action, mine, server, canKeepMine });
      } else {
        chosen = localRule;
      }
    }
    if (chosen) grants.push(chosen);
  }

  return { grants, conflicts };
}
