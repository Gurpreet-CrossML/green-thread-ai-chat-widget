import { mountWidget, type MountedWidget } from "./features/chatbot/mount";
import type { VehicleSelection } from "./features/chatbot/components/Widget";

interface ChatbotInstance {
  init: () => void;
  destroy: () => void;
  openWithVehicle: (selection: VehicleSelection) => void;
}

declare global {
  interface Window {
    Chatbot: ChatbotInstance;
    renkaatPendingVehicleSelection?: VehicleSelection;
  }
}

const VEHICLE_SELECTION_EVENT = "renkaat:open-with-vehicle";

class Chatbot implements ChatbotInstance {
  private widget: MountedWidget | null = null;

  init(): void {
    if (this.widget) {
      console.warn("Renkaat Chatbot is already initialized");
      return;
    }

    try {
      this.widget = mountWidget();
    } catch (error) {
      console.error("Error initializing Renkaat chatbot:", error);
    }
  }

  openWithVehicle(selection: VehicleSelection): void {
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
      console.error("Invalid vehicle selection:", selection);
      return;
    }

    // Preserve selection until the React event listener is ready.
    window.renkaatPendingVehicleSelection = selection;

    // Initialize the widget if it is not already mounted.
    this.init();

    // Notify the widget to open and process the selection.
    window.dispatchEvent(
      new CustomEvent(VEHICLE_SELECTION_EVENT, {
        detail: selection,
      }),
    );
  }

  destroy(): void {
    this.widget?.unmount();
    this.widget = null;
    window.renkaatPendingVehicleSelection = undefined;
  }
}

const chatbot = new Chatbot();
window.Chatbot = chatbot;

// Automatically mount unless explicitly disabled.
const autoMount = () => {
  if (document.querySelector("script[data-chatbot-no-autostart]")) {
    return;
  }

  chatbot.init();
};

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", autoMount);
} else {
  autoMount();
}
