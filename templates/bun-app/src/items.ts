/** The example resource: copy this file, its test and its migration for your own. */
import { endpoint } from "./context.ts";
import { found } from "./kit/endpoint.ts";
import { type Infer, pageOf, pageQuery, s, toPage } from "./kit/schema.ts";

const item = s.object({
  id: s.uuid(),
  name: s.string(),
  note: s.nullable(s.string()),
  done: s.boolean(),
  created_at: s.dateTime(),
});
export type Item = Infer<typeof item>;

const id = { id: s.uuid() };
const name = s.string({ min: 1, max: 200 });
const note = s.nullable(s.string({ max: 2000 }));

export const items = {
  "GET /api/items": endpoint({ query: pageQuery, output: pageOf(item) }, async ({ query, sql }) => {
    const { limit = 20, after = null } = query;
    // Ids are UUIDv7, so their order is the order of creation: newest first.
    const rows = await sql<Item>`
      select * from items
      where ${after}::uuid is null or id < ${after}::uuid
      order by id desc limit ${limit + 1}`;
    return toPage(rows, limit);
  }),

  "POST /api/items": endpoint({ body: { name, note: s.optional(note) }, output: item, status: 201 }, async ({ body, sql }) => {
    const [row] = await sql<Item>`
      insert into items (id, name, note)
      values (${Bun.randomUUIDv7()}, ${body.name}, ${body.note ?? null})
      returning *`;
    return found(row);
  }),

  "GET /api/items/:id": endpoint({ params: id, output: item }, async ({ params, sql }) => {
    const [row] = await sql<Item>`select * from items where id = ${params.id}`;
    return found(row);
  }),

  "PATCH /api/items/:id": endpoint(
    { params: id, body: { name: s.optional(name), note: s.optional(note), done: s.optional(s.boolean()) }, output: item },
    async ({ params, body, sql }) => {
      // A missing field keeps its value; `note: null` clears the note.
      const [row] = await sql<Item>`
        update items set
          name = coalesce(${body.name}, name),
          note = case when ${body.note === undefined}::boolean then note else ${body.note} end,
          done = coalesce(${body.done}::boolean, done)
        where id = ${params.id}
        returning *`;
      return found(row);
    },
  ),

  "DELETE /api/items/:id": endpoint({ params: id }, async ({ params, sql }) => {
    const [row] = await sql`delete from items where id = ${params.id} returning id`;
    found(row);
  }),
};
