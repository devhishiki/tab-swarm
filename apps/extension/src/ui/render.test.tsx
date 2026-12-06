import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OffscreenApp } from "../offscreen/OffscreenApp.js";
import { PopupApp } from "../popup/PopupApp.js";
import { ViewerApp } from "../viewer/ViewerApp.js";

describe("Extension UI entrypoints", () => {
  it("renders PopupApp with explicit unconfigured OIDC message when unconfigured", () => {
    const html = renderToStaticMarkup(
      <PopupApp config={{ signalingUrl: null, oidc: null }} />,
    );
    expect(html).toContain("tab-swarm");
    expect(html).toContain("Panic Lock");
    expect(html).toContain("OIDC is not configured");
  });

  it("renders OffscreenApp idle status", () => {
    const html = renderToStaticMarkup(<OffscreenApp />);
    expect(html).toContain("tab-swarm Offscreen Host");
    expect(html).toContain("Status: idle");
  });

  it("renders ViewerApp with valid #room=<uuid> fragment and rejects invalid fragments", () => {
    const validUuid = "550e8400-e29b-41d4-a716-446655440000";
    const configuredHtml = renderToStaticMarkup(
      <ViewerApp
        initialHash={`#room=${validUuid}`}
        config={{ signalingUrl: "http://localhost:8080", oidc: null }}
      />,
    );
    expect(configuredHtml).toContain(validUuid);
    expect(configuredHtml).toContain("Waiting for host approval");

    const unconfiguredHtml = renderToStaticMarkup(
      <ViewerApp
        initialHash={`#room=${validUuid}`}
        config={{ signalingUrl: null, oidc: null }}
      />,
    );
    expect(unconfiguredHtml).toContain(
      "Signaling server URL is not configured (VITE_SIGNALING_URL).",
    );
    expect(unconfiguredHtml).not.toContain("Waiting for host approval");

    const invalidHtml = renderToStaticMarkup(
      <ViewerApp
        initialHash="#room=invalid-id"
        config={{ signalingUrl: "http://localhost:8080", oidc: null }}
      />,
    );
    expect(invalidHtml).toContain("Invalid room ID in URL fragment");

    const emptyHtml = renderToStaticMarkup(
      <ViewerApp
        initialHash=""
        config={{ signalingUrl: "http://localhost:8080", oidc: null }}
      />,
    );
    expect(emptyHtml).toContain("No room selected");
  });
});
