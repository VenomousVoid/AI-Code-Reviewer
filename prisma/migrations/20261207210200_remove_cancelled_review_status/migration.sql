UPDATE "review_jobs"
SET
    "status" = 'FAILED',
    "error_code" = COALESCE("error_code", 'USER_CANCELLED'),
    "error_message" = COALESCE("error_message", 'Cancelled by user'),
    "locked_at" = NULL
WHERE "status"::text = 'CANCELLED';

ALTER TYPE "ReviewJobStatus" RENAME TO "ReviewJobStatus_old";

CREATE TYPE "ReviewJobStatus" AS ENUM (
    'QUEUED',
    'FETCHING',
    'ANALYZING',
    'VALIDATING',
    'PUBLISHING',
    'COMPLETED',
    'PARTIALLY_COMPLETED',
    'FAILED',
    'SUPERSEDED'
);

ALTER TABLE "review_jobs"
    ALTER COLUMN "status" DROP DEFAULT,
    ALTER COLUMN "status" TYPE "ReviewJobStatus"
        USING ("status"::text::"ReviewJobStatus"),
    ALTER COLUMN "status" SET DEFAULT 'QUEUED'::"ReviewJobStatus";

DROP TYPE "ReviewJobStatus_old";
