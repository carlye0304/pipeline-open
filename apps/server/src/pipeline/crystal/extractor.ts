import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import type { KnowledgeMessage } from "../messages.ts";
import { extractLocalTerms, stripSecretNotes, stripToUserProse } from "./model.ts";
import * as Crystals from "./service.ts";

const MAX_TURNS_PER_RUN = 3;

export const extractForThread = Effect.fn("Crystal.extractForThread")(function* (threadId: string) {
  const sql = yield* SqlClient.SqlClient;
  const crystals = yield* Crystals.CrystalService;
  const models = yield* Crystals.CrystalModels;
  const settings = yield* crystals.config();
  // Matches `orchestration_v2_projection_messages_crystal_user_idx` so processed turns never
  // read or parse `payload_json`.
  const eligibleIds = sql`
    SELECT m.message_id AS id, m.thread_id AS threadId, m.created_at AS createdAt
    FROM orchestration_v2_projection_messages m
      INDEXED BY orchestration_v2_projection_messages_crystal_user_idx
    WHERE m.thread_id = ${threadId}
      AND m.role = 'user'
      AND m.streaming = 0
      AND (CASE WHEN json_valid(m.payload_json) THEN json_extract(m.payload_json, '$.notification') END) IS NULL
      AND (CASE WHEN json_valid(m.payload_json) THEN json_extract(m.payload_json, '$.scheduledTaskId') END) IS NULL
      AND (CASE WHEN json_valid(m.payload_json) THEN json_extract(m.payload_json, '$.linkedSender') END) IS NULL
      AND coalesce(CASE WHEN json_valid(m.payload_json) THEN json_extract(m.payload_json, '$.workflowScript') END, 0) = 0
      AND coalesce(CASE WHEN json_valid(m.payload_json) THEN json_extract(m.payload_json, '$.idleCompaction') END, 0) = 0
      AND NOT EXISTS (
        SELECT 1 FROM pipeline_crystal_processed_anchors a WHERE a.anchor_id = m.message_id
      )
      AND (m.run_id IS NULL OR EXISTS (
        SELECT 1 FROM orchestration_v2_projection_runs r WHERE r.run_id = m.run_id AND r.completed_at IS NOT NULL
      ))
    ORDER BY m.created_at DESC, m.message_id DESC
  `;

  const pending = yield* sql.withTransaction(
    Effect.gen(function* () {
      const [activeThread] = yield* sql`
        SELECT 1 FROM orchestration_v2_projection_threads
        WHERE thread_id = ${threadId} AND deleted_at IS NULL
      `;
      if (!activeThread) return [] as KnowledgeMessage[];
      const newest = yield* sql<KnowledgeMessage>`
        WITH newest_ids AS (${eligibleIds} LIMIT ${MAX_TURNS_PER_RUN})
        SELECT m.message_id AS id, m.thread_id AS threadId, m.role, m.created_at AS createdAt,
               coalesce(json_extract(m.payload_json, '$.text'), '') AS text
        FROM newest_ids n
        JOIN orchestration_v2_projection_messages m ON m.message_id = n.id
        ORDER BY n.createdAt DESC, n.id DESC
      `;
      if (newest.length === 0) return newest;
      if (newest.length === MAX_TURNS_PER_RUN) {
        yield* sql`
          INSERT OR IGNORE INTO pipeline_crystal_processed_anchors (anchor_id, thread_id)
          SELECT id, threadId FROM (${eligibleIds} LIMIT -1 OFFSET ${MAX_TURNS_PER_RUN})
        `;
      }
      return [...newest].reverse();
    }),
  );

  for (const message of pending) {
    const prose = stripToUserProse(message.text);
    const occurrence = { threadId, anchorId: message.id, day: message.createdAt.slice(0, 10) };
    const local = settings.passiveEnabled ? extractLocalTerms(prose) : [];
    const extra =
      settings.passiveEnabled && prose.length >= 4 && models.generateTerms
        ? yield* models.generateTerms(prose)
        : [];
    const missed = yield* sql.withTransaction(
      Effect.gen(function* () {
        const [claimed] = yield* sql`
        INSERT OR IGNORE INTO pipeline_crystal_processed_anchors (anchor_id, thread_id)
        SELECT ${message.id}, ${threadId}
        FROM orchestration_v2_projection_threads
        WHERE thread_id = ${threadId} AND deleted_at IS NULL
        RETURNING anchor_id
      `;
        if (!claimed) return [];
        const seeds = yield* crystals.scanSeedsForTurn(stripSecretNotes(message.text), occurrence);
        const events = yield* crystals.recordTermOccurrences(
          [...local, ...extra.slice(0, 16)],
          occurrence,
        );
        for (const { type, ...attributes } of events) yield* Effect.logDebug(type, attributes);
        return seeds;
      }),
    );
    if (settings.semanticScanEnabled)
      yield* crystals.scanSeedsSemantically(missed, prose, occurrence);
  }
  yield* crystals.sweepIdleNuclei();
});
