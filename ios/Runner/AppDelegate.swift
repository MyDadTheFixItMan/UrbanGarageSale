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
    // --dart-define=SQUARE_APPLICATION_ID, through Info.plist's SquareApplicationID (see the
    // Runner scheme's build pre-action and Flutter/SquareDefines.xcconfig).
    let applicationId = (Bundle.main.object(forInfoDictionaryKey: "SquareApplicationID") as? String) ?? ""
    if !applicationId.isEmpty && !applicationId.hasPrefix("$(") {
      MobilePaymentsSDK.initialize(squareApplicationID: applicationId)
    } else {
      NSLog("UrbanPay: SQUARE_APPLICATION_ID was not set at build time; Tap to Pay is off.")
    }
    GeneratedPluginRegistrant.register(with: self)
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }
}
