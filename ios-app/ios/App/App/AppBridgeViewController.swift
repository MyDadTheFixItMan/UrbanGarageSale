import UIKit
import WebKit
import Capacitor

/// The app's Capacitor screen. Same as Capacitor's own, except that the native features (share,
/// location, sign-in, notifications) only answer the website itself: messages from any other
/// site, or from a frame inside a page (ads, Stripe, reCAPTCHA), are dropped.
class AppBridgeViewController: CAPBridgeViewController {

    /// The only sites allowed to use the native features.
    static let trustedHosts: Set<String> = ["www.urbangaragesales.com.au", "urbangaragesales.com.au"]

    /// Capacitor's message handler is registered as "bridge" (WebViewDelegationHandler).
    private static let bridgeHandlerName = "bridge"

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        guard let handler = (bridge as? CapacitorBridge)?.webViewDelegationHandler else {
            // Only after a Capacitor update changed its internals. Check before shipping such an update.
            assertionFailure("Couldn't install the trusted-origin check on the native bridge")
            return
        }
        // Swap Capacitor's handler for one that checks where each message came from first. This runs
        // before the first page loads, so no message can arrive unchecked.
        handler.contentController.removeScriptMessageHandler(forName: Self.bridgeHandlerName)
        handler.contentController.add(TrustedOriginMessageHandler(forwardingTo: handler), name: Self.bridgeHandlerName)
    }

    /// True for a message from the main page of the website, over HTTPS.
    static func isTrusted(_ frame: WKFrameInfo) -> Bool {
        let origin = frame.securityOrigin
        return frame.isMainFrame && origin.protocol == "https" && trustedHosts.contains(origin.host.lowercased())
    }
}

/// Passes a message on to Capacitor only if it came from a trusted page.
private final class TrustedOriginMessageHandler: NSObject, WKScriptMessageHandler {
    // Weak: the handler owns the content controller, which keeps this object alive.
    private weak var target: WKScriptMessageHandler?

    init(forwardingTo target: WKScriptMessageHandler) {
        self.target = target
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard AppBridgeViewController.isTrusted(message.frameInfo) else {
            CAPLog.print("⚡️  Dropped a native call from an untrusted page: \(message.frameInfo.securityOrigin.host)")
            return
        }
        target?.userContentController(userContentController, didReceive: message)
    }
}
