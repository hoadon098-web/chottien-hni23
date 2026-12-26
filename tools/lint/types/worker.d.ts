// Kiểu môi trường & binding của Cloudflare Worker Gateway (worker/src/**/*.js).
// Dùng riêng cho bước kiểm tra kiểu: node tools/lint/typecheck.mjs (tsconfig.worker.json).

interface Error {
  status?: number;
  code?: string;
  idkitMessage?: string;
}

/** Node đọc thẳng từ RTDB: { payload: chuỗi JSON, updatedAt } (bản cũ có thể không gói payload). */
interface CloudNodeRaw {
  payload?: string;
  updatedAt?: number;
  [key: string]: unknown;
}

interface SubtleCrypto {
  timingSafeEqual(a: BufferSource, b: BufferSource): boolean;
}

interface R2HTTPMetadata {
  contentType?: string;
  contentLanguage?: string;
  contentDisposition?: string;
  contentEncoding?: string;
  contentCacheControl?: string;
  cacheExpiry?: Date;
}

interface R2Object {
  key: string;
  version?: string;
  size: number;
  etag?: string;
  httpEtag?: string;
  checksums?: any;
  uploaded?: Date;
  httpMetadata?: R2HTTPMetadata;
  customMetadata?: Record<string, string>;
}

interface R2ObjectBody extends R2Object {
  body?: ReadableStream;
  bodyUsed?: boolean;
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
  json<T = any>(): Promise<T>;
  blob(): Promise<Blob>;
  /** Thuộc tính giả trong unit test R2 mock. */
  v?: any;
}

interface R2PutOptions {
  httpMetadata?: R2HTTPMetadata;
  customMetadata?: Record<string, string>;
}

interface R2ListOptions {
  limit?: number;
  prefix?: string;
  cursor?: string;
  delimiter?: string;
  startAfter?: string;
  include?: ("httpMetadata" | "customMetadata")[];
}

interface R2Objects {
  objects: R2Object[];
  truncated: boolean;
  cursor?: string;
  delimitedPrefixes?: string[];
}

interface R2Bucket {
  head(key: string): Promise<R2Object | null>;
  get(key: string): Promise<R2ObjectBody | null>;
  put(
    key: string,
    value: ReadableStream | ArrayBuffer | ArrayBufferView | string | null | Blob,
    options?: R2PutOptions
  ): Promise<R2Object | null>;
  delete(keys: string | string[]): Promise<void>;
  list(options?: R2ListOptions): Promise<R2Objects>;
}

interface ExecutionContext {
  waitUntil(promise: Promise<any>): void;
  passThroughOnException(): void;
}

interface ScheduledEvent {
  cron: string;
  scheduledTime: number;
  noRetry?(): void;
}

interface WorkerDeps {
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Số lần gọi mạng của cả lượt chạy (withCallCount). */
  calls?: { n: number };
}

interface WorkerEnv {
  // Vars (wrangler.toml / runtime)
  FIREBASE_PROJECT_ID?: string;
  FIREBASE_DB_URL?: string;
  DEFAULT_STORE_ID?: string;
  ALLOWED_STORE_IDS?: string;
  ALLOWED_ORIGINS?: string;
  EOD_CRON_HOUR_VN?: string | number;
  EOD_CRON_MINUTE_VN?: string | number;
  REMIND_CRON_HOUR_VN?: string | number;
  REMIND_CRON_MINUTE_VN?: string | number;
  CRON_EOD_STORE_IDS?: string;
  ZALO_MODE?: string;
  BACKUP_HOUR_VN?: string | number;
  BACKUP_KEEP_DAYS?: string | number;
  BACKUP_QUOTA_GB?: string | number;
  ALIAS_RATE_LIMIT_WINDOW_MS?: string | number;
  ALIAS_RATE_LIMIT_MAX?: string | number;
  ALIAS_KEY_RATE_LIMIT_MAX?: string | number;
  ALIAS_NAME_RATE_LIMIT_MAX?: string | number;
  FIREBASE_PROJECT_NUMBER?: string;
  APP_CHECK_ENFORCE?: string | boolean;
  FIREBASE_APP_ID?: string;
  APP_CHECK_JWKS_URL?: string;
  APP_CHECK_JWKS_COOLDOWN_MS?: string | number;
  // Secrets
  FIREBASE_CLIENT_EMAIL?: string;
  FIREBASE_PRIVATE_KEY?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  ZALO_BOT_TOKEN?: string;
  ZALO_CHAT_ID?: string;
  ZALO_WEBHOOK_URL?: string;
  ZALO_WEBHOOK_SECRET?: string;
  GOOGLE_DRIVE_CLIENT_ID?: string;
  GOOGLE_DRIVE_CLIENT_SECRET?: string;
  // R2 Binding
  R2_BACKUP_EXPECTED?: string;
  BACKUP_BUCKET?: R2Bucket;
}
