/**
 * Dependency-free application error reporter for Knotplane Observability.
 */
export type ErrorLevel = "fatal" | "error" | "warning" | "info";
export type StackFrame = { filename: string; line?: number; column?: number; function?: string };
export type CapturedException = { type: string; value: string; stack?: string };
export type ErrorEvent = { eventId: string; timestamp: number; level: ErrorLevel; message: string; exception?: CapturedException; frames?: StackFrame[]; environment?: string; release?: string; tags?: Record<string, string>; traceId?: string };
export type CaptureContext = Omit<Partial<ErrorEvent>, "eventId" | "timestamp" | "exception" | "frames"> & { tags?: Record<string, string> };
export type IngestResult = { eventId: string; accepted: true; issueId: string; deduplicated: boolean };
type BaseOptions = { ingestUrl: string; publicKey: string; environment?: string; release?: string; tags?: Record<string, string>; maxPayloadBytes?: number; retryDelayMs?: number; fetch?: typeof globalThis.fetch; sleep?: (milliseconds: number) => Promise<void> };
export type ObservabilityClientOptions = BaseOptions & ({ secret: string; browser?: false } | { browser: true; secret?: never });

const MAX_MESSAGE = 8_192;
const MAX_STACK = 32_768;
const MAX_TAGS = 32;
const MAX_TAG_LENGTH = 200;
const MAX_FRAMES = 100;
const secretPattern = /(?:authorization|cookie|password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)\s*[:=]\s*(?:bearer\s+)?[^\s,;]+/gi;

export class KnotplaneObservability {
  private readonly endpoint: string;
  private readonly fetcher: typeof globalThis.fetch;
  private readonly defaults: Pick<ErrorEvent, "environment" | "release"> & { tags: Record<string, string> };
  private readonly maxPayloadBytes: number;
  private readonly retryDelayMs: number;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly secret: string | null;

  constructor(options: ObservabilityClientOptions) {
    const base = safeIngestUrl(options.ingestUrl);
    if (!validKey(options.publicKey) || (!options.browser && !validKey(options.secret))) throw new Error("Knotplane ingest key is invalid");
    if (typeof options.fetch !== "function" && typeof globalThis.fetch !== "function") throw new Error("Knotplane Observability requires fetch");
    this.endpoint = `${base}/api/v1/ingest/v1/projects/${encodeURIComponent(options.publicKey)}/events`;
    this.fetcher = options.fetch ?? globalThis.fetch;
    this.defaults = { environment: optionalBounded(options.environment, "environment", 128), release: optionalBounded(options.release, "release", 256), tags: normalizeTags(options.tags) };
    this.maxPayloadBytes = boundedInteger(options.maxPayloadBytes ?? 65_536, "maxPayloadBytes", 1_024, 262_144);
    this.retryDelayMs = boundedInteger(options.retryDelayMs ?? 250, "retryDelayMs", 0, 10_000);
    this.sleep = options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
    this.secret = options.browser ? null : options.secret;
  }

  async captureException(value: unknown, context: CaptureContext = {}): Promise<IngestResult | null> {
    const exception = exceptionFrom(value);
    return this.capture({ ...context, message: context.message ?? exception.value, exception, frames: framesFromStack(exception.stack) });
  }

  async captureMessage(message: string, context: CaptureContext = {}): Promise<IngestResult | null> {
    return this.capture({ ...context, message });
  }

  installGlobalHandlers(): () => void {
    if (typeof globalThis.addEventListener !== "function") return () => undefined;
    const onError = (event: ErrorEventLike) => { void this.captureException(event.error ?? event.message, { level: "error" }); };
    const onRejection = (event: PromiseRejectionLike) => { void this.captureException(event.reason, { level: "error" }); };
    globalThis.addEventListener("error", onError);
    globalThis.addEventListener("unhandledrejection", onRejection);
    return () => { globalThis.removeEventListener("error", onError); globalThis.removeEventListener("unhandledrejection", onRejection); };
  }

  private async capture(context: CaptureContext & Pick<ErrorEvent, "message"> & Partial<Pick<ErrorEvent, "exception" | "frames">>): Promise<IngestResult | null> {
    try {
      const event = this.event(context);
      const body = JSON.stringify(event);
      if (utf8Bytes(body) > this.maxPayloadBytes) return null;
      return await this.send(body, event.eventId);
    } catch { return null; }
  }

  private event(context: CaptureContext & Pick<ErrorEvent, "message"> & Partial<Pick<ErrorEvent, "exception" | "frames">>): ErrorEvent {
    const environment = context.environment ?? this.defaults.environment;
    const release = context.release ?? this.defaults.release;
    const message = redact(bounded(context.message, "message", MAX_MESSAGE));
    const exception = context.exception === undefined ? undefined : {
      type: redact(bounded(context.exception.type, "exception type", 512)),
      value: redact(bounded(context.exception.value, "exception value", MAX_MESSAGE)),
      ...(context.exception.stack === undefined ? {} : { stack: redact(bounded(context.exception.stack, "exception stack", MAX_STACK)) }),
    };
    return { eventId: uuid(), timestamp: Date.now(), level: context.level ?? "error", message, ...(exception === undefined ? {} : { exception }), ...(context.frames === undefined ? {} : { frames: context.frames.slice(0, MAX_FRAMES).map(normalizeFrame) }), ...(environment === undefined ? {} : { environment: optionalBounded(environment, "environment", 128) }), ...(release === undefined ? {} : { release: optionalBounded(release, "release", 256) }), tags: { ...this.defaults.tags, ...normalizeTags(context.tags) }, ...(context.traceId === undefined ? {} : { traceId: bounded(context.traceId, "traceId", 256) }) };
  }

  private async send(body: string, eventId: string): Promise<IngestResult | null> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const headers: Record<string, string> = { accept: "application/json", "content-type": "application/json" };
        if (this.secret) headers.authorization = `Ingest ${this.secret}`;
        const response = await this.fetcher(this.endpoint, { method: "POST", headers, body, keepalive: true });
        if (response.ok) return validateResult(await response.json(), eventId);
        if (attempt === 0 && (response.status === 429 || response.status === 503)) { await this.sleep(this.retryDelayMs); continue; }
        return null;
      } catch { if (attempt === 0) { await this.sleep(this.retryDelayMs); continue; } }
    }
    return null;
  }
}

type ErrorEventLike = { error?: unknown; message?: unknown };
type PromiseRejectionLike = { reason?: unknown };
export function createObservability(options: ObservabilityClientOptions): KnotplaneObservability { return new KnotplaneObservability(options); }
function safeIngestUrl(value: string): string { let url: URL; try { url = new URL(value); } catch { throw new Error("Knotplane ingestUrl must be an absolute URL"); } const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]"; if ((url.protocol !== "https:" && !(loopback && url.protocol === "http:")) || url.username || url.password || url.search || url.hash || url.pathname !== "/") throw new Error("Knotplane ingestUrl must be an HTTPS origin"); return url.origin; }
function validKey(value: string): boolean { return typeof value === "string" && /^[A-Za-z0-9_-]{16,256}$/.test(value); }
function boundedInteger(value: number, name: string, minimum: number, maximum: number): number { if (!Number.isInteger(value) || value < minimum || value > maximum) throw new Error(`Knotplane ${name} is invalid`); return value; }
function bounded(value: string, name: string, maximum: number): string { if (typeof value !== "string" || !value || value.length > maximum) throw new Error(`Knotplane ${name} is invalid`); return value; }
function optionalBounded(value: string | undefined, name: string, maximum: number): string | undefined { return value === undefined ? undefined : bounded(value, name, maximum); }
function redact(value: string): string { return value.replace(secretPattern, (match) => `${match.slice(0, match.indexOf("=") >= 0 ? match.indexOf("=") + 1 : match.indexOf(":") + 1)} [Filtered]`); }
function normalizeTags(tags: Record<string, string> | undefined): Record<string, string> { if (tags === undefined) return {}; const normalized: Record<string, string> = {}; for (const [key, value] of Object.entries(tags).slice(0, MAX_TAGS)) { if (!/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(key) || typeof value !== "string" || value.length > MAX_TAG_LENGTH) continue; normalized[key] = redact(value); } return normalized; }
function normalizeFrame(frame: StackFrame): StackFrame { return { filename: redact(bounded(frame.filename, "frame filename", 2_048)), ...(frame.line === undefined ? {} : { line: boundedInteger(frame.line, "frame line", 1, 10_000_000) }), ...(frame.column === undefined ? {} : { column: boundedInteger(frame.column, "frame column", 1, 10_000_000) }), ...(frame.function === undefined ? {} : { function: redact(bounded(frame.function, "frame function", 512)) }) }; }
function exceptionFrom(value: unknown): CapturedException { if (value instanceof Error) return { type: value.name || "Error", value: value.message || value.name || "Error", ...(value.stack === undefined ? {} : { stack: value.stack }) }; return { type: typeof value, value: String(value) }; }
function framesFromStack(stack: string | undefined): StackFrame[] | undefined { if (!stack) return undefined; return stack.split("\n").slice(1, MAX_FRAMES + 1).map((line) => { const match = /(?:at\s+)?(?:(.*?)\s+\()?(.+?):(\d+):(\d+)\)?$/.exec(line.trim()); return match ? { filename: match[2] ?? "unknown", line: Number(match[3]), column: Number(match[4]), ...(match[1] ? { function: match[1] } : {}) } : { filename: line.trim() || "unknown" }; }); }
function uuid(): string { if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID(); return `kp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 14)}`; }
function utf8Bytes(value: string): number { return new TextEncoder().encode(value).byteLength; }
function validateResult(value: unknown, eventId: string): IngestResult | null { if (!value || typeof value !== "object") return null; const result = value as Partial<IngestResult>; return result.eventId === eventId && result.accepted === true && typeof result.issueId === "string" && typeof result.deduplicated === "boolean" ? result as IngestResult : null; }
