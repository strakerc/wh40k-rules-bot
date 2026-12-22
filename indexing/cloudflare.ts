// A small client for the Cloudflare REST API: D1, Vectorize, Workers AI and R2.
// Error messages carry the HTTP status and Cloudflare's own error text, never the
// request body, so rules text can't leak into the (public) Actions logs.

export interface CloudflareConfig {
  apiToken: string;
  accountId: string;
  databaseId: string;
  vectorizeIndex: string;
  bucket: string;
}

/** Workers AI refused for lack of quota (the free plan's daily neurons). Retry on a later run. */
export class BudgetError extends Error {}

export class CloudflareError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export interface ClientOptions {
  fetch?: typeof fetch;
  /** Least time between two requests. The API allows 1,200 requests per 5 minutes. */
  minIntervalMs?: number;
  retries?: number;
  sleep?: (ms: number) => Promise<void>;
}

type Json = Record<string, unknown>;

interface Envelope<T> {
  success?: boolean;
  errors?: { code?: number; message?: string }[];
  result?: T;
}

/** Vectorize refuses a delete of more ids than this at once (error 40007). */
const MAX_DELETE_IDS = 100;

const API = "https://api.cloudflare.com/client/v4";

export class Cloudflare {
  private readonly fetch: typeof fetch;
  private readonly minInterval: number;
  private readonly retries: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private next = 0;
  requests = 0;

  constructor(readonly config: CloudflareConfig, opts: ClientOptions = {}) {
    this.fetch = opts.fetch ?? fetch;
    this.minInterval = opts.minIntervalMs ?? 300;
    this.retries = opts.retries ?? 4;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private get account() {
    return `${API}/accounts/${this.config.accountId}`;
  }

  private async throttle() {
    const wait = this.next - Date.now();
    if (wait > 0) await this.sleep(wait);
    this.next = Math.max(Date.now(), this.next) + this.minInterval;
  }

  /** Sends one request, retrying rate limits, server errors and network failures. */
  private async request<T>(what: string, url: string, init: RequestInit, onLimit?: () => Error): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      await this.throttle();
      this.requests++;
      let res: Response;
      try {
        res = await this.fetch(url, { ...init, headers: { authorization: `Bearer ${this.config.apiToken}`, ...init.headers } });
      } catch (err) {
        if (attempt < this.retries) {
          await this.sleep(1000 * 2 ** attempt);
          continue;
        }
        throw new CloudflareError(`${what}: network error (${err instanceof Error ? err.name : "unknown"})`, 0);
      }
      const body = (await res.json().catch(() => ({}))) as Envelope<T>;
      if (res.ok && body.success !== false) return body.result as T;

      const detail = (body.errors ?? []).map((e) => `${e.code ?? ""} ${e.message ?? ""}`.trim()).join("; ").slice(0, 300);
      const message = `${what}: HTTP ${res.status}${detail ? ` (${detail})` : ""}`;
      const retryable = res.status === 429 || res.status >= 500;
      if (retryable && attempt < this.retries) {
        const after = Number(res.headers.get("retry-after"));
        await this.sleep(Number.isFinite(after) && after > 0 ? after * 1000 : 1000 * 2 ** attempt);
        continue;
      }
      if (res.status === 429 && onLimit) throw onLimit();
      throw new CloudflareError(message, res.status);
    }
  }

  /** Runs one SQL statement on D1 and returns its rows. */
  async query<Row = Json>(sql: string, params: unknown[] = []): Promise<Row[]> {
    const result = await this.request<{ results?: Row[]; success?: boolean }[]>(
      "D1 query",
      `${this.account}/d1/database/${this.config.databaseId}/query`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sql, params }) },
    );
    return result?.[0]?.results ?? [];
  }

  async embed(model: string, texts: string[]): Promise<number[][]> {
    const result = await this.request<{ data?: number[][] }>(
      "Workers AI",
      `${this.account}/ai/run/${model}`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: texts }) },
      () => new BudgetError("Workers AI daily allowance used up"),
    ).catch((err: unknown) => {
      // Workers AI reports a spent daily allowance as an error code rather than always as a 429.
      if (err instanceof CloudflareError && /\b3036\b|neuron|daily|allocation|quota/i.test(err.message)) throw new BudgetError(err.message);
      throw err;
    });
    if (!result?.data) throw new CloudflareError("Workers AI returned no vectors", 200);
    return result.data;
  }

  async upsertVectors(vectors: { id: string; values: number[]; metadata: Json }[]): Promise<void> {
    if (!vectors.length) return;
    await this.request(
      "Vectorize upsert",
      `${this.account}/vectorize/v2/indexes/${this.config.vectorizeIndex}/upsert`,
      { method: "POST", headers: { "content-type": "application/x-ndjson" }, body: vectors.map((v) => JSON.stringify(v)).join("\n") },
    );
  }

  async deleteVectors(ids: string[]): Promise<void> {
    for (let i = 0; i < ids.length; i += MAX_DELETE_IDS) {
      await this.request(
        "Vectorize delete",
        `${this.account}/vectorize/v2/indexes/${this.config.vectorizeIndex}/delete_by_ids`,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: ids.slice(i, i + MAX_DELETE_IDS) }) },
      );
    }
  }

  async putObject(key: string, data: Uint8Array<ArrayBuffer>, contentType: string): Promise<void> {
    const parts = key.split("/");
    // "." and ".." survive encodeURIComponent and would be collapsed by the URL parser.
    if (parts.some((p) => p === "" || p === "." || p === "..")) throw new CloudflareError("R2 upload: unsafe object key", 0);
    const path = parts.map(encodeURIComponent).join("/");
    await this.request(
      "R2 upload",
      `${this.account}/r2/buckets/${this.config.bucket}/objects/${path}`,
      { method: "PUT", headers: { "content-type": contentType }, body: data },
    );
  }
}
