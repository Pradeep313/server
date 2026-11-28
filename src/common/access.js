export const ACCESS_DEFAULT_MODE = "";
export const ACCESS_ALLOW_MODE = "allow";
export const ACCESS_BLOCK_MODE = "block";

export class AccessError extends Error {
  constructor(message = "interrupted by access control") {
    super(message);
    this.name = "AccessError";
  }
}

/**
 * Checks whether an item passes access control given lists (Array<Set<string>>) and mode.
 */
export function checkAccess(lists, mode, item) {
  let hit = false;
  for (const set of lists) {
    if (set.has(item)) {
      hit = true;
      break;
    }
  }
  switch (mode) {
    case ACCESS_ALLOW_MODE:
      return hit;
    case ACCESS_BLOCK_MODE:
      return !hit;
    default:
      throw new Error(`bad access mode: ${mode}`);
  }
}
