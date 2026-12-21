import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as SqlClient from "effect/sql/SqlClient";
import {
  createMessageSearchTriggers,
  extendedMessageCondition,
  foldedMessageSearchText,
} from "../../orchestration-v2/messageSearchIndex.ts";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE INDEX IF NOT EXISTS orchestration_v2_search_fresh_runs ON orchestration_v2_projection_runs(thread_id, ordinal)
 WHERE json_valid(payload_json) AND json_extract(payload_json,'$.freshContext') = 1`;
  const created = yield* sql`
    CREATE VIRTUAL TABLE IF NOT EXISTS orchestration_v2_extended_message_search USING fts5(
      text,
      content = '',
      contentless_delete = 1,
      tokenize = 'trigram remove_diacritics 1'
    )
  `.pipe(
    Effect.as(true),
    Effect.catchIf(
      (cause) =>
        Predicate.hasProperty(cause.reason.cause, "errcode") && cause.reason.cause.errcode === 1,
      (cause) =>
        Effect.logWarning(
          "Message search index unavailable; search will scan messages.",
          cause,
        ).pipe(Effect.as(false)),
    ),
  );
  if (!created) return;
  yield* createMessageSearchTriggers(sql, true);
  yield* sql`INSERT INTO orchestration_v2_extended_message_search(rowid,text)
 SELECT messages.rowid, ${foldedMessageSearchText(sql)}
 FROM orchestration_v2_projection_messages AS messages WHERE ${extendedMessageCondition(sql)} AND NOT EXISTS (SELECT 1 FROM orchestration_v2_extended_message_search AS indexed_messages WHERE indexed_messages.rowid = messages.rowid)`;
});
