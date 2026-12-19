// invaise #764: the REST API client (Organisation -> API, Bearer ivk_...). The typed methods are generated
// from the OpenAPI spec (src/generated/rest.ts); paging helpers are written by hand on top.
import type { Transport } from './http.js';
import { REST_OPERATIONS, RestOperations, type RestCall, type RestOperationId, type Paging } from './generated/rest.js';

export const REST_BASE_PATH = '/api/v1/public';

type ListOperation = 'listCustomers' | 'listInvoices' | 'listSubscriptions' | 'listProducts';

export class Rest extends RestOperations {
  constructor(private readonly transport: Transport, private readonly bearer: () => string) {
    super();
  }

  protected call: RestCall = <T>(operation: RestOperationId, input: { path?: Record<string, string | number>; query?: object; body?: unknown }) => {
    const op = REST_OPERATIONS[operation];
    const path = op.path.replace(/\{(\w+)\}/g, (_, name: string) => {
      const v = input.path?.[name];
      if (v === undefined) throw new TypeError(`${operation}: missing ${name}`);
      return encodeURIComponent(String(v));
    });
    return this.transport.request<T>({ method: op.method, path: REST_BASE_PATH + path, bearer: this.bearer, query: input.query, body: input.body });
  };

  /**
   * Walks every page of a list operation: `for await (const invoice of invaise.rest.paginate('listInvoices', { status: 'overdue' })) ...`
   * (mind the limit of 60 requests per minute per key).
   */
  async *paginate<Op extends ListOperation>(operation: Op, query: Parameters<RestOperations[Op]>[0] = {} as Parameters<RestOperations[Op]>[0]):
    AsyncGenerator<Awaited<ReturnType<RestOperations[Op]>>['data'][number]> {
    let offset: number | null = Number((query as { offset?: number | string })?.offset ?? 0);
    while (offset !== null) {
      const page = await (this[operation] as (q: object) => Promise<{ data: unknown[]; paging: Paging }>)({ ...(query as object), offset });
      for (const item of page.data) yield item as Awaited<ReturnType<RestOperations[Op]>>['data'][number];
      offset = page.paging.next_offset;
    }
  }
}
