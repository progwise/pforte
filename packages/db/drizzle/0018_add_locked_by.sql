ALTER TABLE "users" ADD COLUMN "locked_by_type" "audit_actor_type";--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "locked_by_id" text;--> statement-breakpoint
-- Who locked the users that are locked now: the actor of the newest "user.lock" event of each, where the audit log has one.
UPDATE "users" SET "locked_by_type" = "event"."actor_type", "locked_by_id" = "event"."actor_id"
FROM (
	SELECT DISTINCT ON ("target_id") "target_id", "actor_type", "actor_id"
	FROM "audit_events"
	WHERE "action" = 'user.lock' AND "target_type" = 'user'
	ORDER BY "target_id", "created_at" DESC, "id" DESC
) AS "event"
WHERE "users"."status" = 'locked' AND "event"."target_id" = "users"."id"::text;
