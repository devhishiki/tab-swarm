import { describe, expect, it, vi } from "vitest";
import type {
  ExtensionRuntimeMessage,
  ExtensionRuntimeResponse,
} from "../shared/messages.js";
import {
  type BackgroundChromeApi,
  createBackgroundController,
  OFFSCREEN_DOCUMENT_PATH,
} from "./index.js";

function createFakeBackgroundChrome() {
  const commandListeners: Array<(cmd: string) => void> = [];
  const messageListeners: Array<
    (
      message: ExtensionRuntimeMessage,
      sender: chrome.runtime.MessageSender,
      sendResponse: (resp: ExtensionRuntimeResponse) => void,
    ) => boolean | undefined
  > = [];

  const setAccessLevel = vi.fn(async () => {});
  const sendMessage = vi.fn(async () => undefined);
  let hasDoc = false;
  const createDocument = vi.fn(async () => {
    hasDoc = true;
  });

  const api: BackgroundChromeApi = {
    storage: {
      session: {
        setAccessLevel,
      },
    },
    commands: {
      onCommand: {
        addListener: (cb) => commandListeners.push(cb),
      },
    },
    runtime: {
      onMessage: {
        addListener: (cb) => messageListeners.push(cb),
      },
      sendMessage,
    },
    offscreen: {
      hasDocument: async () => hasDoc,
      createDocument,
    },
  };

  function dispatchMessage(
    message: ExtensionRuntimeMessage,
  ): Promise<ExtensionRuntimeResponse> {
    return new Promise((resolve) => {
      for (const listener of messageListeners) {
        listener(message, {} as chrome.runtime.MessageSender, resolve);
      }
    });
  }

  return {
    api,
    commandListeners,
    dispatchMessage,
    setAccessLevel,
    sendMessage,
    createDocument,
  };
}

describe("background service worker controller", () => {
  it("sets TRUSTED_CONTEXTS and engages Panic Lock on command", async () => {
    const fake = createFakeBackgroundChrome();
    const controller = createBackgroundController(fake.api);
    controller.register();

    expect(fake.setAccessLevel).toHaveBeenCalledWith({
      accessLevel: "TRUSTED_CONTEXTS",
    });

    for (const cb of fake.commandListeners) {
      cb("panic-lock");
    }

    expect(controller.getState().panicLocked).toBe(true);
    expect(controller.getState().lastPanicSource).toBe("command");
    expect(controller.getState().offscreenStatus).toBe("locked");
    expect(fake.sendMessage).toHaveBeenCalledWith({
      type: "panic-lock",
      source: "command",
    });
  });

  it("handles ensure-offscreen once and tracks panic-lock/reset messages", async () => {
    const fake = createFakeBackgroundChrome();
    const controller = createBackgroundController(fake.api);
    controller.register();

    const r1 = await fake.dispatchMessage({ type: "ensure-offscreen" });
    expect(r1.ok).toBe(true);
    expect(fake.createDocument).toHaveBeenCalledTimes(1);
    expect(fake.createDocument).toHaveBeenCalledWith(
      expect.objectContaining({ url: OFFSCREEN_DOCUMENT_PATH }),
    );

    const r2 = await fake.dispatchMessage({ type: "ensure-offscreen" });
    expect(r2.ok).toBe(true);
    expect(fake.createDocument).toHaveBeenCalledTimes(1);

    const locked = await fake.dispatchMessage({
      type: "panic-lock",
      source: "popup",
    });
    expect(locked.ok && locked.state.panicLocked).toBe(true);

    const reset = await fake.dispatchMessage({ type: "reset-panic-lock" });
    expect(reset.ok && reset.state.panicLocked).toBe(false);
  });
});
