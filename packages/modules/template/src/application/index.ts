import type { Entity } from "../domain/index.js";

export function entityId(entity: Entity): number {
  return entity.id;
}
