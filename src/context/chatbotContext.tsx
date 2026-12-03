import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";

import type {
  Message,
  Product,
  SocketFrame,
  TyreCombination,
} from "@/features/chatbot/types";
import {
  ALLOWED_FORMATS,
  FRESH_CHAT_DELAY_MS,
  MAX_FILES,
  MAX_FILE_SIZE,
} from "@/features/chatbot/constants";
import { captureApiBase } from "@/features/chatbot/services/apis";
import {
  appendMessages,
  ChatSocket,
  createThread,
  extractStreamingMessage,
  fetchCapturePhoto,
  fetchCaptureToken,
  fetchHistory,
  fetchStoreInfo,
  noticeMessage,
  replyFields,
  SessionNotFoundError,
  StoreUnavailableError,
  uploadImages,
  type WidgetSettings,
} from "@/features/chatbot/services/chat";
import { convertFileToBase64 } from "@/lib/utils";
import { CAPTURE_URL, type StoreConfig } from "@/lib/config";
import { FALLBACK_LANG, isSupportedLang, type Lang } from "@/i18n";

interface ChatbotContextValue {
  isOpen: boolean;
  setIsOpen: (v: boolean) => void;
  isExpanded: boolean;
  setIsExpanded: (v: boolean) => void;

  messages: Message[];
  sessionId: string;

  loading: boolean; // waiting for first token / running a tool
  generating: boolean; // streaming the answer
  toolText: string;
  storeLoading: boolean;
  store: StoreConfig | null;

  files: File[];
  /** QR capture photos still downloading; shown as loading tiles. */
  downloadingPhotos: number;
  addFiles: (files: FileList | File[]) => void;
  removeFile: (index: number) => void;
  clearFiles: () => void;

  showQR: boolean;
  setShowQR: (v: boolean) => void;
  /** Mobile capture page link for the QR codes; "" until it is ready. */
  captureLink: string;
  /** The store's look from the dashboard's Widget Customisation, once loaded. */
  widgetSettings: WidgetSettings | null;
  /** Whether the backend accepts this store; null until it has answered. */
  storeConfigured: boolean | null;

  sendMessage: (text: string) => Promise<void>;
  loadCombinationDemo: () => void;
}

const ChatbotContext = createContext<ChatbotContextValue | null>(null);

export const useChatbotContext = () => {
  const ctx = useContext(ChatbotContext);
  if (!ctx)
    throw new Error("useChatbotContext must be used inside <ChatbotProvider>");
  return ctx;
};

export const ChatbotProvider = ({ children }: { children: ReactNode }) => {
  const { t, i18n } = useTranslation();

  const [isOpen, setIsOpen] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [messages, setMessages] = useState<Message[]>(() => [
    { role: "assistant", text: "", created_at: Date.now() },
  ]);
  const [sessionId, setSessionId] = useState("");
  const [loading, setLoading] = useState(false);
  const [storeLoading, setStoreLoading] = useState(true);
  const [store, setStore] = useState<StoreConfig | null>(null);
  const [generating, setGenerating] = useState(false);
  const [toolText, setToolText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [downloadingPhotos, setDownloadingPhotos] = useState(0);
  const [showQR, setShowQR] = useState(false);
  const [captureLink, setCaptureLink] = useState("");
  const [widgetSettings, setWidgetSettings] = useState<WidgetSettings | null>(
    null,
  );
  const [storeConfigured, setStoreConfigured] = useState<boolean | null>(null);

  const storeRef = useRef<StoreConfig | null>(null);
  // Helper to update store state and ref
  const updateStore = (data: StoreConfig | null) => {
    setStore(data);
    storeRef.current = data;
  };

  // ── The store, its look (colours, logo, greeting) and whether the backend
  // accepts it, all from /store/info/ — the widget key identifies the store. ──
  useEffect(() => {
    let cancelled = false;
    fetchStoreInfo().then(({ store: info, configured, settings }) => {
      if (cancelled) return;
      updateStore(info);
      setStoreConfigured(configured);
      setWidgetSettings(settings);
      setStoreLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // The thread's chat socket (Store Signal's `/ws/chat/<thread>/`), the
  // thread id it is open for, and the in-flight thread creation.
  const socketRef = useRef<ChatSocket | null>(null);
  const sessionIdRef = useRef("");
  const creatingRef = useRef<Promise<string> | null>(null);
  // The streamed reply's raw JSON so far, and when that reply started.
  const streamBufferRef = useRef("");
  const streamStartedRef = useRef(false);
  const createdAtRef = useRef(Date.now());
  // Whether a human agent has taken the chat over (no AI reply follows).
  const agentConnectedRef = useRef(false);

  // Cache of tyre image by product page (buy_link). The backend returns
  // image_url=null on some follow-up responses, so we reuse the image first
  // seen for the same tyre to keep the carousel consistent.
  const imageCacheRef = useRef<Map<string, string>>(new Map());

  const enrichProductImages = useCallback((products?: Product[]): Product[] => {
    if (!products?.length) return [];
    const cache = imageCacheRef.current;
    return products.map((p) => {
      const key = p.buy_link;
      if (key && p.image_url) cache.set(key, p.image_url);
      if (key && !p.image_url && cache.has(key)) {
        return { ...p, image_url: cache.get(key) };
      }
      return p;
    });
  }, []);

  const enrichCombinationImages = useCallback(
    (combinations?: TyreCombination[]): TyreCombination[] => {
      return (
        combinations?.map((combination) => ({
          ...combination,
          front_tyres: enrichProductImages(combination.front_tyres),
          rear_tyres: enrichProductImages(combination.rear_tyres),
        })) ?? []
      );
    },
    [enrichProductImages],
  );

  // ── Language priority: ?lang= on the embed script tag, then the store's own
  // configured default, then the page's <html lang>, then the global fallback.
  // Each is validated against SUPPORTED_LANGS, so adding a language to i18n.ts is
  // all that is needed to make it selectable here.
  //
  // The store default deliberately outranks <html lang>: an Estonian store's
  // widget should greet in Estonian even when embedded on a page that declares
  // lang="fi". Only an explicit ?lang= on the embed overrides the store.
  //
  // Runs again once the store resolves (deps include `store`).
  useEffect(() => {
    const getTargetLang = (): Lang => {
      try {
        const script =
          (document.currentScript as HTMLScriptElement | null) ||
          document.querySelector<HTMLScriptElement>(
            'script[src*="chatbot.cjs"], script[src*="chatbot-widget"]',
          );
        if (script?.src) {
          const langParam = new URL(script.src).searchParams
            .get("lang")
            ?.replace(/['"]+/g, "")
            .trim()
            .toLowerCase();
          if (isSupportedLang(langParam)) return langParam;
        }
      } catch {
        /* ignore */
      }
      // Store's configured default wins over the page's <html lang>.
      const storeDefault = store?.defaultLang;
      if (isSupportedLang(storeDefault)) return storeDefault;

      // Accept region-tagged values such as `et-EE` by taking the base subtag.
      const htmlLang = document.documentElement.lang
        ?.split("-")[0]
        .toLowerCase();
      if (isSupportedLang(htmlLang)) return htmlLang;

      return FALLBACK_LANG;
    };

    const target = getTargetLang();
    if (i18n.language !== target) i18n.changeLanguage(target);
  }, [i18n, store]);

  // ── Keep the initial greeting in sync with the active language, or the
  // store's own greeting when one is set in the dashboard. ──
  useEffect(() => {
    const greeting = widgetSettings?.greeting_message?.trim() || t("greeting");
    setMessages((prev) => {
      if (prev.length === 1 && prev[0].role === "assistant") {
        return [
          {
            role: "assistant",
            text: greeting,
            created_at: prev[0].created_at || Date.now(),
          },
        ];
      }
      return prev;
    });
  }, [t, widgetSettings]);

  // ── Socket frames. ──
  const resetStream = () => {
    streamBufferRef.current = "";
    streamStartedRef.current = false;
  };

  const showError = (text: string) => {
    resetStream();
    setLoading(false);
    setGenerating(false);
    setToolText("");
    setMessages((prev) => [
      ...prev.filter((m) => m.role !== "streaming"),
      { role: "assistant", text, created_at: Date.now() },
    ]);
  };

  // Forget a thread the backend has closed, so the next message opens a new one.
  const dropSession = () => {
    socketRef.current?.close();
    socketRef.current = null;
    sessionIdRef.current = "";
    localStorage.removeItem("sessionId");
    setSessionId("");
    setCaptureLink("");
  };

  // The backend ended the thread (inactivity, an agent, or deleted). Forget it
  // now, so a new message opens a new thread, then after a short pause (time
  // to read a closing follow-up) replace the old chat with a fresh greeting.
  const freshChatTimerRef = useRef<number | undefined>(undefined);
  const endThread = () => {
    sessionIdRef.current = "";
    localStorage.removeItem("sessionId");
    setSessionId("");
    setCaptureLink("");
    const greeting = widgetSettings?.greeting_message?.trim() || t("greeting");
    window.clearTimeout(freshChatTimerRef.current);
    freshChatTimerRef.current = window.setTimeout(() => {
      // The customer already started a new chat in the meantime: keep it.
      if (sessionIdRef.current) return;
      socketRef.current?.close();
      socketRef.current = null;
      resetStream();
      setLoading(false);
      setGenerating(false);
      setToolText("");
      setMessages([
        { role: "assistant", text: greeting, created_at: Date.now() },
      ]);
    }, FRESH_CHAT_DELAY_MS);
  };

  const handleFrame = (data: SocketFrame) => {
    if (!data?.success) return;

    switch (data.action_type) {
      case "thread_close":
        endThread();
        return;

      case "connection":
      case "handler_change":
        agentConnectedRef.current = data.chat_handler === "human";
        if (agentConnectedRef.current) {
          setLoading(false);
          setToolText("");
        }
        // Who joined / left: one notice row per event, in time order.
        if (data.action_type === "handler_change" && data.events?.length) {
          const notices = data.events
            .map(noticeMessage)
            .sort((a, b) => a.created_at - b.created_at);
          setMessages((prev) => appendMessages(prev, notices));
        }
        return;

      case "photo_uploaded":
        // A photo taken on the QR capture page: downloaded by id, then a
        // pending attachment like one picked with the paper clip.
        if (data.photo_id && sessionIdRef.current) {
          setDownloadingPhotos((count) => count + 1);
          fetchCapturePhoto(sessionIdRef.current, data.photo_id)
            .then((file) =>
              setFiles((prev) => [...prev, file].slice(0, MAX_FILES)),
            )
            .catch((err) => console.error("QR photo download failed:", err))
            .finally(() =>
              setDownloadingPhotos((count) => Math.max(0, count - 1)),
            );
        }
        return;

      case "tool":
        if (!streamStartedRef.current) setToolText(data.tool_text || "");
        return;

      case "reply_with_ai":
        setLoading(true);
        return;

      case "message":
        break;

      default:
        return;
    }

    // Our own message, echoed back to everyone on the thread.
    if (data.sender === "customer") return;

    // A streamed piece of the AI reply's JSON.
    if (data.chunk) {
      if (!streamStartedRef.current) {
        streamStartedRef.current = true;
        createdAtRef.current = Date.now();
        setLoading(false);
        setToolText("");
        setGenerating(true);
      }
      streamBufferRef.current += data.chunk;
      const text = extractStreamingMessage(streamBufferRef.current);
      if (text !== null) {
        setMessages((prev) => [
          ...prev.filter((m) => m.role !== "streaming"),
          {
            role: "streaming",
            text,
            products: [],
            created_at: createdAtRef.current,
          },
        ]);
      }
      return;
    }

    const final = data.final_update;
    if (!final || typeof final !== "object" || !final.message) return;
    const text = final.message;

    // A human agent writing from the dashboard (live chat).
    if (data.sender === "agent") {
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          text,
          agent_name: final.messaged_by || null,
          created_at: Date.now(),
        },
      ]);
      return;
    }

    // The AI reply (or a follow-up) is complete.
    const createdAt = streamStartedRef.current
      ? createdAtRef.current
      : Date.now();
    const { products, combinations, show_disclaimer, answer_language } =
      replyFields(final.json_content);
    resetStream();
    setLoading(false);
    setGenerating(false);
    setToolText("");
    setMessages((prev) => [
      ...prev.filter((m) => m.role !== "streaming"),
      {
        role: "assistant",
        text,
        products: enrichProductImages(products),
        combinations: enrichCombinationImages(combinations),
        show_disclaimer,
        answer_language,
        created_at: createdAt,
      },
    ]);

    if (final.is_active === false || final.is_active === "false") {
      endThread();
    }
  };

  // Always the latest handler, so the socket never calls a stale closure.
  const handleFrameRef = useRef(handleFrame);
  handleFrameRef.current = handleFrame;

  const connectSocket = (threadId: string) => {
    socketRef.current?.close();
    socketRef.current = new ChatSocket(threadId, {
      onMessage: (data) => handleFrameRef.current(data),
    });
  };

  // ── Restore the thread id from localStorage. ──
  useEffect(() => {
    if (sessionId) return;
    const saved = localStorage.getItem("sessionId");
    if (saved) setSessionId(saved);
  }, [sessionId]);

  // ── Load history once a thread is restored AND the store is resolved, then
  // open its socket. A thread the backend no longer knows (or has closed) is
  // dropped, so the next message starts a fresh one. ──
  useEffect(() => {
    if (!sessionId || !store || sessionIdRef.current === sessionId) return;
    sessionIdRef.current = sessionId;
    fetchHistory(sessionId)
      .then((history) => {
        connectSocket(sessionId);
        if (!history.length) return;
        // Enrich in chronological order so earlier images backfill later ones.
        const enriched = history.map((m) => ({
          ...m,
          products: enrichProductImages(m.products),
          combinations: enrichCombinationImages(m.combinations),
        }));
        setMessages((prev) => appendMessages(prev, enriched));
      })
      .catch((err) => {
        if (err instanceof SessionNotFoundError) {
          dropSession();
        } else {
          connectSocket(sessionId);
        }
      });
  }, [sessionId, store, enrichProductImages, enrichCombinationImages]);

  // Close the socket when the widget unmounts.
  useEffect(
    () => () => {
      socketRef.current?.close();
      window.clearTimeout(freshChatTimerRef.current);
    },
    [],
  );

  // ── The thread id, opening a new thread (and its socket) when there is none. ──
  const ensureSession = async (): Promise<string> => {
    if (sessionIdRef.current) return sessionIdRef.current;
    if (!creatingRef.current) {
      const storeCode = storeRef.current?.code;
      if (!storeCode) throw new StoreUnavailableError();
      creatingRef.current = createThread(storeCode)
        .then((threadId) => {
          sessionIdRef.current = threadId;
          localStorage.setItem("sessionId", threadId);
          setSessionId(threadId);
          connectSocket(threadId);
          return threadId;
        })
        .finally(() => {
          creatingRef.current = null;
        });
    }
    return creatingRef.current;
  };

  // ── QR capture link: needs a thread and a fresh capture token. ──
  useEffect(() => {
    if (showQR && !sessionId && store) {
      ensureSession().catch((err) =>
        console.error("Could not open a chat for the QR upload:", err),
      );
    }
    if (!sessionId) return;
    let cancelled = false;
    fetchCaptureToken(sessionId)
      .then((token) => {
        if (cancelled) return;
        setCaptureLink(
          `${CAPTURE_URL}?session=${encodeURIComponent(sessionId)}` +
            `&token=${encodeURIComponent(token)}` +
            `&api=${encodeURIComponent(captureApiBase)}`,
        );
      })
      .catch((err) => console.error("QR capture link unavailable:", err));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, showQR, store]);

  // ── File handling (jpg/png, ≤20 MB, max 4). ──
  const addFiles = (incoming: FileList | File[]) => {
    const list = Array.from(incoming);
    if (list.length === 0) return;

    const valid = list.filter((file) => {
      const ext = file.name.split(".").pop()?.toLowerCase() || "";
      return ALLOWED_FORMATS.includes(ext) && file.size <= MAX_FILE_SIZE;
    });

    setFiles((prev) => [...prev, ...valid].slice(0, MAX_FILES));
  };

  const removeFile = (index: number) =>
    setFiles((prev) => prev.filter((_, i) => i !== index));

  const clearFiles = () => setFiles([]);

  // ── Send a message over the chat socket; the reply streams back on it. ──
  const sendMessage = async (rawText: string) => {
    const text = rawText.trim();
    if ((!text && files.length === 0) || loading || generating) return;

    const attachments = [...files];
    // With a human agent on the chat no AI reply follows, so no loader.
    if (!agentConnectedRef.current) setLoading(true);

    try {
      const previews = await Promise.all(
        attachments.map(async (file) => ({
          url: await convertFileToBase64(file),
          filename: file.name,
          file_size: file.size,
        })),
      );

      // Optimistically render the user's message.
      setMessages((prev) => [
        ...prev,
        {
          role: "user",
          text,
          images: previews,
          image: previews[0] || {},
          created_at: Date.now(),
        },
      ]);
      clearFiles();
      resetStream();

      const threadId = await ensureSession();
      const imageUrls = await uploadImages(threadId, attachments);

      await socketRef.current?.send({
        message: text,
        image_url: imageUrls.length ? imageUrls : null,
        // The language the widget runs in; the backend answers in the
        // customer's language, falling back to this one.
        language: i18n.language?.split("-")[0] || FALLBACK_LANG,
      });
    } catch (error) {
      console.error("Error sending message:", error);
      // An unregistered store is not retryable, so show a distinct message
      // instead of the generic "try again later".
      showError(
        error instanceof StoreUnavailableError
          ? t("store_unavailable")
          : t("error_occurred"),
      );
    }
  };

  const loadCombinationDemo = () => {
    const createTyre = (
      brand: string,
      model: string,
      size: string,
      price: number,
      availability: boolean,
    ): Product => ({
      brand,
      model,
      size,
      price,
      availability,
      season: "All-season",
      buy_link: "",
    });

    const combinations: TyreCombination[] = [
      {
        brand: "Michelin",
        model: "CrossClimate 2",
        is_premium: true,
        front_tyres: [
          createTyre("Michelin", "CrossClimate 2", "215/50R17", 165, true),
        ],
        rear_tyres: [
          createTyre("Michelin", "CrossClimate 2", "215/50R17", 165, true),
        ],
      },
      {
        brand: "Continental",
        model: "AllSeasonContact 2",
        is_premium: true,
        front_tyres: [
          createTyre(
            "Continental",
            "AllSeasonContact 2",
            "215/50R17",
            150,
            true,
          ),
        ],
        rear_tyres: [
          createTyre(
            "Continental",
            "AllSeasonContact 2",
            "215/50R17",
            150,
            true,
          ),
        ],
      },
      {
        brand: "Goodyear",
        model: "Vector 4Seasons Gen-3",
        is_premium: false,
        front_tyres: [
          createTyre(
            "Goodyear",
            "Vector 4Seasons Gen-3",
            "215/50R17",
            135,
            true,
          ),
        ],
        rear_tyres: [
          createTyre(
            "Goodyear",
            "Vector 4Seasons Gen-3",
            "215/50R17",
            135,
            false,
          ),
        ],
      },
    ];

    setMessages((previous) => [
      ...previous,
      {
        role: "assistant",
        text: "Here are sample tyre combinations for the local UI preview.",
        combinations,
        created_at: Date.now(),
      },
    ]);
  };

  const value: ChatbotContextValue = {
    isOpen,
    setIsOpen,
    isExpanded,
    setIsExpanded,
    messages,
    sessionId,
    loading,
    storeLoading,
    store,
    generating,
    toolText,
    files,
    downloadingPhotos,
    addFiles,
    removeFile,
    clearFiles,
    showQR,
    setShowQR,
    captureLink,
    widgetSettings,
    storeConfigured,
    sendMessage,
    loadCombinationDemo,
  };

  return (
    <ChatbotContext.Provider value={value}>{children}</ChatbotContext.Provider>
  );
};
