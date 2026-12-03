import { ENDPOINTS, chatSocketUrl } from "./apis";
import { getWidgetKey } from "./config";
import type { StoreConfig } from "@/lib/config";
import { apiFetch } from "./http";
import type {
  HandlerEvent,
  Message,
  MessageImage,
  Product,
  ReplyJson,
  TyreCombination,
  ServerMessage,
  SocketFrame,
} from "../types";

/**
 * Thrown when the backend refuses to open a thread for this store (unknown
 * store code, or the store is not fully configured). Not transient, so the
 * caller shows a "contact support" message rather than the generic one.
 */
export class StoreUnavailableError extends Error {
  constructor() {
    super("Store not initialized");
    this.name = "StoreUnavailableError";
  }
}

/**
 * Thrown by `fetchHistory` when the stored thread is unknown or closed. The
 * caller drops the id so the next message starts a fresh thread.
 */
export class SessionNotFoundError extends Error {
  constructor() {
    super("Session not found");
    this.name = "SessionNotFoundError";
  }
}

/**
 * The store's widget settings from the Store Signal dashboard (Settings →
 * Widget Customisation). Every field is optional: anything not set keeps the
 * widget's built-in look.
 */
export interface WidgetSettings {
  /** The store's name, shown in the header. */
  name?: string | null;
  /** Brand colour: header, the customer's bubbles, buttons. */
  primary_color?: string | null;
  /** The bot's message bubbles. */
  secondary_color?: string | null;
  /** Light surfaces, e.g. the message input. */
  tertiary_color?: string | null;
  /** Header logo URL. */
  logo?: string | null;
  /** The bot's first message; empty uses the built-in, translated greeting. */
  greeting_message?: string | null;
}

/** Fetch the store's widget settings; null when they cannot be loaded. */
export type StoreInfoResult = {
  /** The store the widget key belongs to; null when there is none. */
  store: StoreConfig | null;
  /** False when the backend refuses the store (no key, a key for another
   * site, or a store that is not set up). True on an outage, so the chat
   * stays usable and sending reports the error instead. */
  configured: boolean;
  settings: WidgetSettings | null;
};

/** The store, its widget settings, and whether the backend accepts it. */
export async function fetchStoreInfo(): Promise<StoreInfoResult> {
  try {
    const res = await apiFetch(ENDPOINTS.storeInfo);
    // A rejected key or unknown store is a setup problem, not an outage.
    if ([400, 401, 403, 404].includes(res.status)) {
      return { store: null, configured: false, settings: null };
    }
    const json = await res.json().catch(() => null);
    const data = json?.data;
    if (!res.ok || json?.status !== "success" || !data?.code) {
      return { store: null, configured: true, settings: null };
    }
    return {
      store: {
        code: data.code,
        name: data.name ?? "",
        defaultLang: data.default_language ?? null,
      },
      configured: true,
      settings: { name: data.name ?? null, ...(data.widget ?? {}) },
    };
  } catch (err) {
    console.error("Store info unavailable:", err);
    return { store: null, configured: true, settings: null };
  }
}

/** Open a new chat thread for the store; returns its id. */
export async function createThread(storeCode: string): Promise<string> {
  const res = await apiFetch(ENDPOINTS.newThread, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ store_code: storeCode, customer_id: null }),
  });
  const json = await res.json().catch(() => null);
  const threadId = json?.status === "success" ? json?.data?.thread_id : null;
  if (!threadId) throw new StoreUnavailableError();
  return String(threadId);
}

/** The image URL(s) a stored message carries, as the widget's image list. */
function toImages(imageUrl: unknown): MessageImage[] {
  const urls = Array.isArray(imageUrl) ? imageUrl : imageUrl ? [imageUrl] : [];
  return urls
    .filter((url): url is string => typeof url === "string" && url !== "")
    .map((url) => ({ url }));
}

/** The reply fields the tyre assistant stores in a message's json_content. */
export function replyFields(jsonContent: ReplyJson | null | undefined): {
  products: Product[];
  combinations: TyreCombination[];
  show_disclaimer: boolean;
  answer_language: string | null;
} {
  return {
    products: Array.isArray(jsonContent?.recommendations)
      ? jsonContent.recommendations
      : [],
    combinations: Array.isArray(jsonContent?.combinations)
      ? jsonContent.combinations
      : [],
    show_disclaimer: Boolean(jsonContent?.show_disclaimer),
    answer_language: jsonContent?.answer_language || null,
  };
}

/** Map a stored thread message into the widget's Message shape. */
export function mapHistoryMessage(msg: ServerMessage): Message {
  const images = toImages(msg?.image_url);
  return {
    role: msg.role === "user" ? "user" : "assistant",
    text: msg.message || "",
    images,
    image: images[0] || {},
    created_at: Date.parse(msg.created_at) || Date.now(),
    agent_name: msg.role === "assistant" ? msg.messaged_by || null : null,
    ...replyFields(msg.json_content),
  };
}

/** An agent joined / left event as a notice row in the message list. */
export function noticeMessage(event: HandlerEvent): Message {
  return {
    role: "assistant",
    text: "",
    created_at: Date.parse(event.created_at ?? "") || Date.now(),
    notice: event,
  };
}

const noticeId = (m: Message) =>
  m.notice?.id == null ? null : String(m.notice.id);

/**
 * `prev` followed by `next`, skipping notices whose event id is already
 * shown, so an event from both the live frame and the history appears once.
 */
export function appendMessages(prev: Message[], next: Message[]): Message[] {
  const seen = new Set(prev.map(noticeId));
  return [
    ...prev,
    ...next.filter((m) => {
      const id = noticeId(m);
      if (id === null) return true;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    }),
  ];
}

/** A history item: a message, or an agent joined / left marker. */
type HistoryItem = ServerMessage | (HandlerEvent & { type: "handler_event" });

/** Fetch the thread's prior conversation. */
export async function fetchHistory(threadId: string): Promise<Message[]> {
  const res = await apiFetch(ENDPOINTS.threadMessages(threadId));
  if (res.status === 404) throw new SessionNotFoundError();
  if (!res.ok) {
    // Transient failure — keep the thread id and let it be retried later.
    console.error("Error fetching chat history:", res.statusText);
    return [];
  }
  const json = await res.json();
  if (json?.data?.is_closed) throw new SessionNotFoundError();
  // One chronological list; agent markers become notice rows in place.
  const history: HistoryItem[] = json?.data?.history ?? [];
  return history.flatMap((item) => {
    if (!item) return [];
    if (item.type === "handler_event") return [noticeMessage(item)];
    const shown =
      (item.role === "user" || item.role === "assistant") &&
      item.message_type !== "internal" &&
      item.message_type !== "ai_action";
    return shown ? [mapHistoryMessage(item)] : [];
  });
}

/** Upload the attached photos for a thread; returns their public URLs. */
export async function uploadImages(
  threadId: string,
  files: File[],
): Promise<string[]> {
  if (!files.length) return [];
  const form = new FormData();
  form.append("thread_id", threadId);
  files.forEach((file) => form.append("images", file));
  const res = await apiFetch(ENDPOINTS.uploadImages, {
    method: "POST",
    body: form,
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || json?.status !== "success") {
    throw new Error("Image upload failed.");
  }
  return (json?.data ?? []).map((item: { url: string }) => item.url);
}

/** A short-lived token that lets the mobile capture page send photos here. */
export async function fetchCaptureToken(threadId: string): Promise<string> {
  const res = await apiFetch(ENDPOINTS.captureToken(threadId), {
    method: "POST",
  });
  const json = await res.json().catch(() => null);
  const token = json?.data?.capture_token;
  if (!res.ok || !token) throw new Error("Capture token unavailable.");
  return token;
}

/**
 * A photo sent from the QR capture page. The socket frame names it by id; the
 * photo itself is downloaded here, as it is too big for a socket message.
 */
export async function fetchCapturePhoto(
  threadId: string,
  photoId: string,
): Promise<File> {
  const res = await apiFetch(ENDPOINTS.capturePhoto(threadId, photoId));
  if (!res.ok) throw new Error("Captured photo unavailable.");
  const blob = await res.blob();
  const ext = blob.type === "image/png" ? "png" : "jpg";
  return new File([blob], `camera_${Date.now()}.${ext}`, { type: blob.type });
}

/**
 * Extract the `"message"` value from a reply's partial JSON as it streams in.
 * Returns null until the key has arrived.
 */
export function extractStreamingMessage(raw: string): string | null {
  const match = raw.match(/"message"\s*:\s*"((?:\\.|[^"\\])*)/);
  if (!match) return null;
  return match[1]
    .replace(/\\"/g, '"')
    .replace(/\\n/g, "\n")
    .replace(/\\\\/g, "\\");
}

export type ConnectionStatus = "connecting" | "open" | "closed";

type ChatSocketOptions = {
  onMessage: (data: SocketFrame) => void;
  onStatusChange?: (status: ConnectionStatus) => void;
};

/**
 * The thread's chat socket, reconnecting with exponential backoff (1s up to
 * 30s) like the Store Signal widget. `send` waits for the socket to be open.
 */
export class ChatSocket {
  private socket: WebSocket | null = null;
  private retryAttempt = 0;
  private retryTimer: number | null = null;
  private closed = false;
  private openWaiters: Array<() => void> = [];

  constructor(
    private readonly threadId: string,
    private readonly options: ChatSocketOptions,
  ) {
    this.connect();
  }

  private connect(): void {
    this.options.onStatusChange?.("connecting");
    const ws = new WebSocket(chatSocketUrl(this.threadId, getWidgetKey()));
    this.socket = ws;

    ws.onopen = () => {
      this.retryAttempt = 0;
      this.options.onStatusChange?.("open");
      const waiters = this.openWaiters;
      this.openWaiters = [];
      waiters.forEach((resolve) => resolve());
    };

    ws.onmessage = (event) => {
      try {
        this.options.onMessage(JSON.parse(event.data));
      } catch (err) {
        console.error("Failed to handle chat socket frame:", err);
      }
    };

    ws.onerror = (error) => console.error("WebSocket error:", error);

    ws.onclose = (event) => {
      this.options.onStatusChange?.("closed");
      // 2000: the thread was ended server-side; do not reconnect to it.
      if (this.closed || event.code === 2000 || this.retryTimer) return;
      const delay = Math.min(1000 * 2 ** this.retryAttempt, 30000);
      this.retryTimer = window.setTimeout(() => {
        this.retryTimer = null;
        this.retryAttempt += 1;
        if (!this.closed) this.connect();
      }, delay);
    };
  }

  /** Resolves once the socket is open (immediately if it already is). */
  waitOpen(timeoutMs = 10000): Promise<void> {
    if (this.socket?.readyState === WebSocket.OPEN) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(
        () => reject(new Error("Chat connection timed out.")),
        timeoutMs,
      );
      this.openWaiters.push(() => {
        window.clearTimeout(timer);
        resolve();
      });
    });
  }

  /** Send a JSON frame once the socket is open. */
  async send(data: unknown): Promise<void> {
    await this.waitOpen();
    this.socket?.send(JSON.stringify(data));
  }

  close(): void {
    this.closed = true;
    if (this.retryTimer) window.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.socket) {
      this.socket.onclose = null;
      this.socket.onmessage = null;
      this.socket.close();
      this.socket = null;
    }
  }
}
