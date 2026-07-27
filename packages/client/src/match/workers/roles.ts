/**
 * Which authored figure a job shows, and when.
 *
 * ## A role is art, not a job
 *
 * `render/units/catalogue.ts` says it and this is the table that depends on it: a Farmer is a `Sower` while
 * sowing and a `Harvester` while reaping, and almost every job swaps to a transporter asset for its loaded
 * walk home — because those two GLBs are the only ones carrying anything.
 *
 * `loaded` rather than "phase 3", so a Forester — which produces nothing and walks home empty — keeps its
 * own asset for the whole cycle.
 */

import { JobKind, type Family } from "@blico/shared";
import type { CharacterRole } from "../../render/units/catalogue";

export function roleFor(family: Family, loaded: boolean, reaping: boolean): CharacterRole {
  if (loaded) {
    if (family.carrying < 0) return ownRole(family, reaping);
    return family.job === JobKind.Lumberjack ? "LumberjackTransporter" : "GoodTransporter";
  }
  return ownRole(family, reaping);
}

function ownRole(family: Family, reaping: boolean): CharacterRole {
  switch (family.job) {
    case JobKind.Forager:
      return "Collector";
    case JobKind.Fisher:
      return "Fisher";
    case JobKind.Lumberjack:
      return "Lumberjack";
    case JobKind.Forester:
      return "Sower";
    case JobKind.Farmer:
      return reaping ? "Harvester" : "Sower";
    default:
      // Shepherd, Transporter and Baker have no authored figure of their own: the style spec's villager
      // is what a person doing indoor or driving work looks like.
      return "Inhabitant";
  }
}
