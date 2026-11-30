import UIKit
import WebKit
import Capacitor

/// The app's Capacitor screen. Same as Capacitor's own, except that the native features (share,
/// location, sign-in, notifications, cookies) only answer the website itself: calls from any other
/// site, or from a frame inside a page (reCAPTCHA, ads), are refused. Capacitor takes calls through
/// two channels, and both are checked:
///  - its "bridge" script message handler (plugin calls), and
///  - JavaScript prompt() panels (its synchronous calls, e.g. CapacitorCookies).
/// Used by Main.storyboard. If a Capacitor update stops these checks installing, the app stops at
/// launch (so it shows up in TestFlight) rather than run unprotected.
class AppBridgeViewController: CAPBridgeViewController {

    /// The only sites allowed to use the native features.
    static let trustedHosts: Set<String> = ["www.urbangaragesales.com.au", "urbangaragesales.com.au"]

    /// Capacitor's message handler is registered as "bridge" (WebViewDelegationHandler).
    private static let bridgeHandlerName = "bridge"

    /// The web view holds its UI delegate weakly, so this keeps the checking one alive.
    private var trustedUIDelegate: TrustedPromptUIDelegate?

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        // Runs before the first page loads, so no call can arrive unchecked.
        guard let handler = (bridge as? CapacitorBridge)?.webViewDelegationHandler, let webView = webView else {
            fatalError("Couldn't install the trusted-origin checks on Capacitor's bridge (Capacitor update?)")
        }
        handler.contentController.removeScriptMessageHandler(forName: Self.bridgeHandlerName)
        handler.contentController.add(TrustedOriginMessageHandler(forwardingTo: handler), name: Self.bridgeHandlerName)

        guard webView.uiDelegate === handler else {
            fatalError("Capacitor's web view has an unexpected UI delegate (Capacitor update?)")
        }
        let uiDelegate = TrustedPromptUIDelegate(forwardingTo: handler)
        trustedUIDelegate = uiDelegate
        webView.uiDelegate = uiDelegate
    }

    /// True for the main page of the website, over HTTPS.
    static func isTrusted(_ frame: WKFrameInfo) -> Bool {
        let origin = frame.securityOrigin
        return frame.isMainFrame && origin.protocol == "https" && trustedHosts.contains(origin.host.lowercased())
    }
}

/// Passes a plugin call on to Capacitor only if it came from a trusted page.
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

/// Capacitor's UI delegate with one change: prompt() panels (Capacitor's synchronous native
/// calls) from anything but a trusted page get no answer. Every other UI delegate method
/// Capacitor implements (alert, confirm, new windows) is passed straight on.
private final class TrustedPromptUIDelegate: NSObject, WKUIDelegate {
    private let target: WebViewDelegationHandler

    init(forwardingTo target: WebViewDelegationHandler) {
        self.target = target
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        guard AppBridgeViewController.isTrusted(frame) else {
            CAPLog.print("⚡️  Refused a prompt from an untrusted page: \(frame.securityOrigin.host)")
            completionHandler(nil)
            return
        }
        target.webView(webView, runJavaScriptTextInputPanelWithPrompt: prompt, defaultText: defaultText,
                       initiatedByFrame: frame, completionHandler: completionHandler)
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        target.webView(webView, runJavaScriptAlertPanelWithMessage: message, initiatedByFrame: frame, completionHandler: completionHandler)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        target.webView(webView, runJavaScriptConfirmPanelWithMessage: message, initiatedByFrame: frame, completionHandler: completionHandler)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        target.webView(webView, createWebViewWith: configuration, for: navigationAction, windowFeatures: windowFeatures)
    }
}
