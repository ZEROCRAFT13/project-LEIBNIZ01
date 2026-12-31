import { DatabaseError } from "pg";

/** DB のトリガーが断ったときの日本語の文（RAISE EXCEPTION）。ほかのエラーなら null */
export const dbRefusal = (error: unknown): string | null => (error instanceof DatabaseError && error.code === "P0001" ? error.message : null);

/** 断られたら、例外にせず「できない理由」で返す */
export async function orRefusal<T>(work: Promise<T>): Promise<T | { ok: false; message: string }> {
  try {
    return await work;
  } catch (error) {
    const message = dbRefusal(error);
    if (message) return { ok: false, message };
    throw error;
  }
}
