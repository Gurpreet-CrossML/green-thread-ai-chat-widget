import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useTranslation } from "react-i18next";
import { ChatbotProvider, useChatbotContext } from "@/context/chatbotContext";
import { cn } from "@/lib/utils";
import { DEFAULT_CHATBOT_CONFIG } from "../constants";
import { ThemeRoot } from "./ThemeRoot";
import { Header } from "./Header";
import { MessagesTab } from "./MessagesTab";
import { QRDialog } from "./QRDialog";
import { IconChat } from "./Icons";

export interface VehicleSelection {
  vehicle: string;
  model: string;
  tyre_types: string[];
}
declare global {
  interface Window {
    renkaatPendingVehicleSelection?: VehicleSelection;
  }
}
const VEHICLE_SELECTION_EVENT = "renkaat:open-with-vehicle";

function LauncherButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <motion.button
      className="rk-launcher-pill"
      onClick={onClick}
      aria-label="Open chat"
      initial={{ scale: 0, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      whileHover={{ scale: 1.03 }}
      whileTap={{ scale: 0.97 }}
    >
      <div className="rk-launcher-pill-icon">
        <IconChat />
      </div>
      <div className="rk-launcher-pill-text">
        <span className="rk-launcher-pill-title">{t("launcher_title")}</span>
        <span className="rk-launcher-pill-subtitle">
          {t("launcher_subtitle")}
        </span>
      </div>
      <svg
        className="rk-launcher-pill-arrow"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2.5}
      >
        <path d="M9 5l7 7-7 7" />
      </svg>
    </motion.button>
  );
}

function Widget() {
  const { t } = useTranslation();
  const {
    isOpen,
    setIsOpen,
    isExpanded,
    store,
    storeLoading,
    widgetSettings,
    storeConfigured,
    loading,
    generating,
    sendMessage,
  } = useChatbotContext();

  // Vehicle selection integration
  const [pendingMessage, setPendingMessage] = useState<string | null>(null);
  const sendingRef = useRef(false);

  const handleVehicleSelection = useCallback(
    (event: Event) => {
      const customEvent = event as CustomEvent<VehicleSelection>;
      const selection = customEvent.detail;

      // Clear the queued selection after receiving the event.
      window.renkaatPendingVehicleSelection = undefined;
      if (
        !selection ||
        typeof selection.vehicle !== "string" ||
        !selection.vehicle.trim() ||
        typeof selection.model !== "string" ||
        !selection.model.trim() ||
        !Array.isArray(selection.tyre_types) ||
        selection.tyre_types.length === 0 ||
        !selection.tyre_types.every(
          (type) => typeof type === "string" && type.trim().length > 0,
        )
      ) {
        console.error("Invalid vehicle selection data:", selection);
        return;
      }
      const message = [
        "Hi! I need help choosing tyres for my vehicle.",
        "",
        `Vehicle: ${selection.vehicle.trim()}`,
        `Model: ${selection.model.trim()}`,
        "",
        "Preferred tyre types:",
        ...selection.tyre_types.map((type) => `- ${type.trim()}`),
        "",
        "Can you help me find the right tyres for my vehicle?",
      ].join("\n");

      setIsOpen(true);
      setPendingMessage(message);

      console.log("Vehicle selection received:", selection);
    },
    [setIsOpen],
  );

  // Listen for vehicle selections from the host website.
  useEffect(() => {
    window.addEventListener(VEHICLE_SELECTION_EVENT, handleVehicleSelection);

    // Process a selection received before the listener mounted.
    if (window.renkaatPendingVehicleSelection) {
      window.dispatchEvent(
        new CustomEvent(VEHICLE_SELECTION_EVENT, {
          detail: window.renkaatPendingVehicleSelection,
        }),
      );
    }

    return () => {
      window.removeEventListener(
        VEHICLE_SELECTION_EVENT,
        handleVehicleSelection,
      );
    };
  }, [handleVehicleSelection]);

  // Send the predefined message when the chatbot is ready.
  useEffect(() => {
    if (
      !pendingMessage ||
      storeLoading ||
      !store ||
      loading ||
      generating ||
      sendingRef.current
    ) {
      return;
    }

    sendingRef.current = true;

    sendMessage(pendingMessage)
      .then(() => {
        setPendingMessage(null);
      })
      .catch((error) => {
        console.error("Failed to send vehicle selection message:", error);
      })
      .finally(() => {
        sendingRef.current = false;
      });
  }, [pendingMessage, storeLoading, store, loading, generating, sendMessage]);

  return (
    <ThemeRoot config={DEFAULT_CHATBOT_CONFIG} settings={widgetSettings}>
      <AnimatePresence>
        {isOpen && (
          <motion.div
            key="panel"
            className={cn("rk-panel", isExpanded && "expanded")}
            initial={{ opacity: 0, y: 16, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 16, scale: 0.96 }}
            transition={{ duration: 0.2, ease: "easeOut" }}
          >
            {storeLoading ? (
              <div className="rk-loading-container">
                <div className="rk-spinner"></div>
                <p className="rk-loading-text">Initializing</p>
              </div>
            ) : !store ? (
              <div className="rk-no-store-container">
                {storeConfigured === false ? (
                  <>
                    <p className="rk-no-store-message">{t("no_store_title")}</p>
                    <p className="rk-no-store-submessage">
                      {t("no_store_body")}
                    </p>
                  </>
                ) : (
                  <p className="rk-no-store-message">{t("error_occurred")}</p>
                )}

                <button
                  className="rk-close-btn"
                  onClick={() => setIsOpen(false)}
                >
                  {t("ok")}
                </button>
              </div>
            ) : (
              <>
                <Header store={store} />
                <MessagesTab />
                <QRDialog />
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {!isOpen && <LauncherButton onClick={() => setIsOpen(true)} />}
    </ThemeRoot>
  );
}

export function ChatbotWidget() {
  return (
    <ChatbotProvider>
      <Widget />
    </ChatbotProvider>
  );
}
