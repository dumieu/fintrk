import { db, resilientQuery } from "@/lib/db";
import { statements } from "@/lib/db/schema";
import { and, desc, eq, ne } from "drizzle-orm";

/**
 * What an upload is, relative to what the user has uploaded before.
 *
 *  new          never seen
 *  updated      a file with this name was imported before, with different content
 *  duplicate    these exact bytes were imported already
 *  in_progress  these exact bytes are waiting or being processed
 *  retry        these exact bytes failed, or produced nothing, last time
 *
 * Only identical content (SHA-256) is ever treated as the same file. A name
 * and a size say nothing: a statement exported again later in the month keeps
 * its name and gains rows, and must always be read.
 */
export type UploadState = "new" | "updated" | "duplicate" | "in_progress" | "retry";

export type UploadLookup = {
  state: UploadState;
  /** The statement with identical content (duplicate, in_progress, retry). */
  statementId: number | null;
  /** The earlier statement with the same name (updated). */
  supersedesId: number | null;
};

export async function lookupUpload(
  userId: string,
  fileName: string,
  fileHash: string | null,
): Promise<UploadLookup> {
  if (fileHash) {
    const [same] = await resilientQuery(() =>
      db
        .select({
          id: statements.id,
          status: statements.status,
          imported: statements.transactionsImported,
          duplicate: statements.transactionsDuplicate,
        })
        .from(statements)
        .where(and(eq(statements.userId, userId), eq(statements.fileHash, fileHash)))
        .orderBy(desc(statements.createdAt))
        .limit(1),
    );
    if (same) {
      if (same.status === "uploaded" || same.status === "processing") {
        return { state: "in_progress", statementId: same.id, supersedesId: null };
      }
      const empty = (same.imported ?? 0) === 0 && (same.duplicate ?? 0) === 0;
      if (same.status === "failed" || empty) {
        return { state: "retry", statementId: same.id, supersedesId: null };
      }
      return { state: "duplicate", statementId: same.id, supersedesId: null };
    }
  }

  const [named] = await resilientQuery(() =>
    db
      .select({ id: statements.id })
      .from(statements)
      .where(
        and(
          eq(statements.userId, userId),
          eq(statements.fileName, fileName),
          eq(statements.status, "completed"),
          fileHash ? ne(statements.fileHash, fileHash) : undefined,
        ),
      )
      .orderBy(desc(statements.createdAt))
      .limit(1),
  );
  return named
    ? { state: "updated", statementId: null, supersedesId: named.id }
    : { state: "new", statementId: null, supersedesId: null };
}
