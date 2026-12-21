import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS orchestration_v2_projection_topics (
      thread_id TEXT NOT NULL,
      topic_id TEXT NOT NULL,
      status TEXT NOT NULL,
      latest_run_ordinal INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      PRIMARY KEY(thread_id, topic_id)
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_topics_status_idx
    ON orchestration_v2_projection_topics(thread_id, status, latest_run_ordinal DESC)
  `;
});
