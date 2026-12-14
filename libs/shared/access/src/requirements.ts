import { SetMetadata } from "@nestjs/common";
import type { PermissionKey, PermissionPortal } from "./catalog";

export const REQUIREMENT_KEY = "truckmoov:requirement";

/** What a caller must hold to use a route. */
export type Requirement =
  | { kind: "permissions"; permissions: PermissionKey[] }
  /** A resource: reading needs its read permission, anything else its manage one. */
  | { kind: "resource"; resource: string }
  /** Any signed-in user of the route's portal, acting on their own account. */
  | { kind: "signed-in" }
  /** Any one of these resources: reading needs one read permission, anything else one manage permission. */
  | { kind: "any-resource"; resources: string[] };

/** The route needs every one of these permissions. */
export const Requires = (...permissions: PermissionKey[]) =>
  SetMetadata(REQUIREMENT_KEY, { kind: "permissions", permissions } satisfies Requirement);

/**
 * Every route in the controller works on one resource, e.g. "tenant.vehicles":
 * GET and HEAD need tenant.vehicles.read, every other method tenant.vehicles.manage.
 */
export const OnResource = (resource: `${PermissionPortal}.${string}`) =>
  SetMetadata(REQUIREMENT_KEY, { kind: "resource", resource } satisfies Requirement);

/** Like OnResource, but holding any one of the resources is enough. */
export const OnAnyResource = (...resources: `${PermissionPortal}.${string}`[]) =>
  SetMetadata(REQUIREMENT_KEY, { kind: "any-resource", resources } satisfies Requirement);

/** Self-service: the caller's own profile, session or settings. */
export const SignedIn = () => SetMetadata(REQUIREMENT_KEY, { kind: "signed-in" } satisfies Requirement);

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function actionFor(method: string): "read" | "manage" {
  return READ_METHODS.has(method.toUpperCase()) ? "read" : "manage";
}

/** The permissions a request needs under a requirement. Empty means none. */
export function neededPermissions(requirement: Requirement, method: string): PermissionKey[] {
  const action = actionFor(method);
  switch (requirement.kind) {
    case "permissions":
      return requirement.permissions;
    case "resource":
      return [`${requirement.resource}.${action}` as PermissionKey];
    case "any-resource":
    case "signed-in":
      return [];
  }
}

/** Whether held permissions meet a requirement for this method. Null held means none. */
export function requirementMet(requirement: Requirement, method: string, held: readonly PermissionKey[] | null): boolean {
  if (requirement.kind === "any-resource") {
    const action = actionFor(method);
    return held !== null && requirement.resources.some((resource) => held.includes(`${resource}.${action}` as PermissionKey));
  }
  const needed = neededPermissions(requirement, method);
  if (needed.length === 0) return true;
  return held !== null && needed.every((permission) => held.includes(permission));
}

export const FEATURE_KEY = "truckmoov:feature";

/** The route belongs to a feature: refused as not found while it is off for the caller's organisation. */
export const Feature = (key: string) => SetMetadata(FEATURE_KEY, key);
