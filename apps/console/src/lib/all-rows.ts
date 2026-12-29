type Page = { data: unknown; error: { message: string } | null };

/**
 * Every row of a query. Supabase returns at most 1,000 rows per request (a project setting) and
 * drops the rest without saying so, so this keeps asking until a page comes back empty.
 * The query must sort by something unique, or rows can repeat or go missing between pages.
 */
export async function allRows<T>(page: (from: number, to: number) => PromiseLike<Page>, size = 1000): Promise<T[]> {
  const out: T[] = [];
  for (;;) {
    const { data, error } = await page(out.length, out.length + size - 1);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as T[];
    if (rows.length === 0) return out;
    out.push(...rows);
  }
}
