import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Eliminates full table scans in pipeline_reap_message trigger and crystal cascade deletes.
  yield* sql`
    CREATE INDEX IF NOT EXISTS pipeline_snippets_message
    ON pipeline_snippets(message_id)
    WHERE message_id IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS pipeline_crystal_terms_crystal
    ON pipeline_crystal_terms(crystal_id)
    WHERE crystal_id IS NOT NULL
  `;

  // Eliminates TEMP B-TREE sorting in ScratchReferences.list.
  yield* sql`
    CREATE INDEX IF NOT EXISTS pipeline_scratch_created_id
    ON pipeline_scratch_refs(created_at DESC, id, expires_at)
  `;

  // Covering partial index for Crystal.extractForThread eligible user messages.
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_messages_crystal_user_idx
    ON orchestration_v2_projection_messages(thread_id, created_at DESC, message_id DESC, run_id)
    WHERE role = 'user'
      AND streaming = 0
      AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.notification') END) IS NULL
      AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.scheduledTaskId') END) IS NULL
      AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.linkedSender') END) IS NULL
      AND coalesce(CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.workflowScript') END, 0) = 0
      AND coalesce(CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.idleCompaction') END, 0) = 0
  `;

  // Partial index for project-scoped threads with linked pull requests (FeishuSandbox.knowledge).
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_project_pull_requests_idx
    ON orchestration_v2_projection_threads(project_id)
    WHERE deleted_at IS NULL
      AND (CASE WHEN json_valid(payload_json) THEN json_type(payload_json, '$.pullRequests[0]') END) IS NOT NULL
  `;

  // Partial open-wait and step-ordering indexes for WorkflowStore hot queries.
  yield* sql`
    CREATE INDEX IF NOT EXISTS workflow_waits_open_deadline
    ON workflow_waits(deadline)
    WHERE signalled_at IS NULL AND deadline IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS workflow_waits_open_requests
    ON workflow_waits(opened_at, run_id, name)
    WHERE signalled_at IS NULL AND request_json IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS workflow_waits_open_watches
    ON workflow_waits(opened_at)
    WHERE signalled_at IS NULL AND watch_json IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS workflow_waits_open_key
    ON workflow_waits(key, opened_at)
    WHERE signalled_at IS NULL AND key IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS workflow_steps_run_started
    ON workflow_steps(run_id, started_at DESC, status)
    WHERE kind != 'queue'
  `;

  // Covering partial expression indexes for UsageService.readT3Sessions.
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_provider_threads_native_usage_idx
    ON orchestration_v2_projection_provider_threads(
      (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.nativeThreadRef.nativeId') END),
      driver
    )
    WHERE (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.nativeThreadRef.nativeId') END) IS NOT NULL
      AND COALESCE(thread_id, '') NOT LIKE 'import:%'
      AND COALESCE(thread_id, '') NOT LIKE 'thread:import:%'
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_provider_threads_head_usage_idx
    ON orchestration_v2_projection_provider_threads(
      (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.nativeConversationHeadRef.nativeId') END),
      driver
    )
    WHERE (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.nativeConversationHeadRef.nativeId') END) IS NOT NULL
      AND COALESCE(thread_id, '') NOT LIKE 'import:%'
      AND COALESCE(thread_id, '') NOT LIKE 'thread:import:%'
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_run_attempts_native_thread_idx
    ON orchestration_v2_projection_run_attempts(
      (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.nativeThreadId') END),
      provider_thread_id
    )
    WHERE (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.nativeThreadId') END) IS NOT NULL
  `;
});
