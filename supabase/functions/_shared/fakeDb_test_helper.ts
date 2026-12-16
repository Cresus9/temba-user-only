// deno-lint-ignore-file no-explicit-any
/** In-memory Supabase-ish fake for unit tests: select/eq/is/in/maybeSingle/await, insert, update(...).eq/is/select. */
export function fakeDb(tables: Record<string, any[]>, opts: { failTable?: string; insertError?: any } = {}) {
  const log: { op: string; table: string; payload?: any }[] = [];
  const from = (table: string) => {
    const rows = (tables[table] ||= []);
    const filters: ((r: any) => boolean)[] = [];
    let mode: "select" | "update" = "select";
    let patch: any = null;
    const run = () => {
      if (opts.failTable === table) return { data: null, error: { message: "relation does not exist", code: "42P01" } };
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      if (mode === "update") {
        hit.forEach((r) => Object.assign(r, patch));
        log.push({ op: "update", table, payload: patch });
      }
      return { data: hit.map((r) => ({ ...r })), error: null };
    };
    const chain: any = {
      select: () => chain,
      eq: (c: string, v: any) => (filters.push((r) => r[c] === v), chain),
      is: (c: string, v: any) => (filters.push((r) => (r[c] ?? null) === v), chain),
      in: (c: string, vs: any[]) => (filters.push((r) => vs.includes(r[c])), chain),
      maybeSingle: () => {
        const out = run();
        if (out.error) return Promise.resolve(out);
        return Promise.resolve({ data: out.data?.[0] ?? null, error: null });
      },
      then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
      insert: (payload: any) => {
        log.push({ op: "insert", table, payload });
        if (opts.failTable === table) return Promise.resolve({ error: { message: "nope", code: "42P01" } });
        if (opts.insertError) return Promise.resolve({ error: opts.insertError });
        rows.push({ ...payload });
        return Promise.resolve({ error: null });
      },
      update: (p: any) => ((mode = "update"), (patch = p), chain),
    };
    return chain;
  };
  return { from, log, tables };
}
