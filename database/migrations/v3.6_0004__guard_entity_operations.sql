-- V3.6 stage 0 follow-up: DB-level guards for the entity operation log.
-- Forward only. Applied once; checksum drift fails startup.
-- Business content is insert-only; lifecycle projections are constrained
-- (monotonic status, terminal restored); one change row per operation target.

CREATE FUNCTION guard_entity_operation_mutation() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'entity_operations rows are append-only and cannot be deleted';
  END IF;
  IF NEW.public_id IS DISTINCT FROM OLD.public_id
     OR NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.namespace_id IS DISTINCT FROM OLD.namespace_id
     OR NEW.operation_type IS DISTINCT FROM OLD.operation_type
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.actor_id IS DISTINCT FROM OLD.actor_id
     OR NEW.actor_type IS DISTINCT FROM OLD.actor_type
     OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW.before_snapshot IS DISTINCT FROM OLD.before_snapshot
     OR NEW.after_snapshot IS DISTINCT FROM OLD.after_snapshot
     OR NEW.reverses_operation_id IS DISTINCT FROM OLD.reverses_operation_id
     OR NEW.retry_of_operation_id IS DISTINCT FROM OLD.retry_of_operation_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'entity operation % business content is immutable', OLD.id;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT ((OLD.status = 'completed' AND NEW.status IN ('partially_reverted', 'reverted')) OR
            (OLD.status = 'partially_reverted' AND NEW.status = 'reverted')) THEN
      RAISE EXCEPTION 'invalid entity operation status transition % -> %', OLD.status, NEW.status;
    END IF;
  END IF;
  IF OLD.revert_status = 'restored' AND NEW.revert_status IS DISTINCT FROM OLD.revert_status THEN
    RAISE EXCEPTION 'entity operation revert_status restored is terminal';
  END IF;
  IF NEW.revert_status = 'pending' AND OLD.revert_status <> 'pending' THEN
    RAISE EXCEPTION 'entity operation revert_status cannot return to pending';
  END IF;
  IF NEW.reverted_by_operation_id IS NOT NULL THEN
    IF NEW.status <> 'reverted' THEN
      RAISE EXCEPTION 'reverted_by_operation_id requires status reverted';
    END IF;
    IF OLD.reverted_by_operation_id IS NOT NULL
       AND NEW.reverted_by_operation_id IS DISTINCT FROM OLD.reverted_by_operation_id THEN
      RAISE EXCEPTION 'reverted_by_operation_id is immutable once set';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_entity_operations_guard
  BEFORE UPDATE OR DELETE ON entity_operations
  FOR EACH ROW EXECUTE FUNCTION guard_entity_operation_mutation();

CREATE FUNCTION guard_entity_operation_change_mutation() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'entity_operation_changes rows are append-only and cannot be deleted';
  END IF;
  IF NEW.operation_id IS DISTINCT FROM OLD.operation_id
     OR NEW.target_type IS DISTINCT FROM OLD.target_type
     OR NEW.target_id IS DISTINCT FROM OLD.target_id
     OR NEW.target_public_id IS DISTINCT FROM OLD.target_public_id
     OR NEW.change_action IS DISTINCT FROM OLD.change_action
     OR NEW.before_state IS DISTINCT FROM OLD.before_state
     OR NEW.after_state IS DISTINCT FROM OLD.after_state
     OR NEW.before_version IS DISTINCT FROM OLD.before_version
     OR NEW.after_version IS DISTINCT FROM OLD.after_version
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'entity operation change % business content is immutable', OLD.id;
  END IF;
  IF OLD.revert_status = 'restored' THEN
    RAISE EXCEPTION 'entity operation change revert_status restored is terminal';
  END IF;
  IF NEW.revert_status = 'pending' AND OLD.revert_status <> 'pending' THEN
    RAISE EXCEPTION 'entity operation change revert_status cannot return to pending';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_entity_operation_changes_guard
  BEFORE UPDATE OR DELETE ON entity_operation_changes
  FOR EACH ROW EXECUTE FUNCTION guard_entity_operation_change_mutation();

CREATE UNIQUE INDEX uk_entity_operation_changes_target
  ON entity_operation_changes(operation_id, target_type, target_id);
