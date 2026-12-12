import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type ViewBounds = { x: number; y: number; width: number; height: number };

interface FakeView {
  webContents: Record<string, unknown>;
  setBounds(bounds: ViewBounds): void;
  setVisible(visible: boolean): void;
}

const { createdViews, partition, contentView } = vi.hoisted(() => {
  const views: FakeView[] = [];
  return {
    createdViews: views,
    partition: {
      setPermissionRequestHandler: vi.fn(),
      setPermissionCheckHandler: vi.fn(),
    },
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
  };
});

vi.mock("electron", () => ({
  WebContentsView: class {
    webContents = {
      on: vi.fn(),
      executeJavaScript: vi.fn().mockResolvedValue("already"),
      isDestroyed: vi.fn().mockReturnValue(false),
      getURL: vi.fn().mockReturnValue(""),
      loadURL: vi.fn().mockResolvedValue(undefined),
      canGoBack: vi.fn().mockReturnValue(false),
      canGoForward: vi.fn().mockReturnValue(false),
      goBack: vi.fn(),
      goForward: vi.fn(),
      reload: vi.fn(),
      stop: vi.fn(),
      setZoomFactor: vi.fn(),
      close: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      navigationHistory: {
        canGoBack: vi.fn().mockReturnValue(false),
        canGoForward: vi.fn().mockReturnValue(false),
        goBack: vi.fn(),
        goForward: vi.fn(),
      },
    };
    setBounds = vi.fn();
    setVisible = vi.fn();
    constructor() {
      createdViews.push(this as unknown as FakeView);
    }
  },
  session: { fromPartition: () => partition },
}));

const { createElectronWebViewHost } = await import("../../src/main/web-view-host");

const mainWindow = {
  isDestroyed: () => false,
  getContentSize: () => [1000, 800],
  contentView,
};

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  createdViews.length = 0;
  contentView.addChildView.mockClear();
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  warn.mockRestore();
});

function createdView(): FakeView {
  const created = createdViews[0];
  if (!created) throw new Error("no view created");
  return created;
}

describe("Electron web view bounds", () => {
  it("passes an in-window rectangle through without warning", () => {
    const factory = createElectronWebViewHost({ window: () => mainWindow as never });
    const webView = factory.create({ tabId: "w1", url: "http://127.0.0.1/review" });
    const bounds: ViewBounds = { x: 10, y: 20, width: 300, height: 200 };

    webView.setBounds(bounds);

    expect(createdView().setBounds).toHaveBeenCalledWith(bounds);
    expect(warn).not.toHaveBeenCalled();
  });

  it("clips an oversized rectangle to the content area and warns once", () => {
    const factory = createElectronWebViewHost({ window: () => mainWindow as never });
    const webView = factory.create({ tabId: "w1", url: "http://127.0.0.1/review" });

    webView.setBounds({ x: -5, y: 790, width: 2000, height: 100 });

    expect(createdView().setBounds).toHaveBeenCalledWith({
      x: 0,
      y: 790,
      width: 1000,
      height: 10,
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/clamped native view bounds for w1/);
  });

  it("leaves visibility changes untouched and silent", () => {
    const factory = createElectronWebViewHost({ window: () => mainWindow as never });
    const webView = factory.create({ tabId: "w1", url: "http://127.0.0.1/review" });

    webView.setVisible(false);

    expect(createdView().setVisible).toHaveBeenCalledWith(false);
    expect(warn).not.toHaveBeenCalled();
  });
});
