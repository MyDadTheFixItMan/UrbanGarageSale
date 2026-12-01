import Flutter
import UIKit
import SquareMobilePaymentsSDK

@main
@objc class AppDelegate: FlutterAppDelegate {
  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    // Square's Mobile Payments SDK must start at launch. Its application ID comes from
    // --dart-define=SQUARE_APPLICATION_ID (Info.plist DartDefines holds the build's defines).
    if let applicationId = AppDelegate.dartDefine("SQUARE_APPLICATION_ID"), !applicationId.isEmpty {
      MobilePaymentsSDK.initialize(squareApplicationID: applicationId)
    } else {
      NSLog("UrbanPay: SQUARE_APPLICATION_ID was not set at build time; Tap to Pay is off.")
    }
    GeneratedPluginRegistrant.register(with: self)
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  // Flutter passes --dart-define values to Xcode as DART_DEFINES: base64 "KEY=value" entries,
  // comma separated.
  static func dartDefine(_ key: String) -> String? {
    guard let defines = Bundle.main.object(forInfoDictionaryKey: "DartDefines") as? String else { return nil }
    for entry in defines.split(separator: ",") {
      guard let data = Data(base64Encoded: String(entry)),
            let pair = String(data: data, encoding: .utf8),
            let equals = pair.firstIndex(of: "=") else { continue }
      if pair[..<equals] == key { return String(pair[pair.index(after: equals)...]) }
    }
    return nil
  }
}
