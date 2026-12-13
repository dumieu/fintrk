import { eq } from "drizzle-orm";
import { db, resilientQuery } from "@/lib/db";
import { userCategories } from "@/lib/db/schema";
import {
  buildCategoryPalette,
  DEFAULT_CATEGORY_PALETTE,
  type CategoryPalette,
  type PaletteCategoryInput,
} from "@/lib/category-palette";

/**
 * The signed-in user's palette, built from their own categories so a
 * subcategory has the same nuance in a chart as in the transactions table.
 * Never throws: charts fall back to name-only colors.
 */
export async function loadCategoryPalette(userId: string): Promise<CategoryPalette> {
  try {
    const rows = await resilientQuery(() =>
      db
        .select({ id: userCategories.id, name: userCategories.name, parentId: userCategories.parentId })
        .from(userCategories)
        .where(eq(userCategories.userId, userId)),
    );
    const top = new Map<number, PaletteCategoryInput & { subcategories: { id: number; name: string }[] }>();
    for (const row of rows) {
      if (row.parentId == null) top.set(row.id, { id: row.id, name: row.name, subcategories: [] });
    }
    for (const row of rows) {
      if (row.parentId == null) continue;
      top.get(row.parentId)?.subcategories.push({ id: row.id, name: row.name });
    }
    return buildCategoryPalette(Array.from(top.values()));
  } catch {
    return DEFAULT_CATEGORY_PALETTE;
  }
}
