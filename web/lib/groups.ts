import type { Group } from "./data";

/** The groups to name for somebody: not the one around a subgroup they are in, because the subgroup's label has it. */
export const innermost = (groupIds: readonly number[], groups: readonly Group[]) =>
  groupIds.filter((id) => !groups.some((group) => group.parentId === id && groupIds.includes(group.id)));
