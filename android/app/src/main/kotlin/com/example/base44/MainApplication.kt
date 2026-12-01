package com.example.urbangarageSale

import android.app.Application
import android.util.Log
import com.squareup.sdk.mobilepayments.MobilePaymentsSdk

// Starts Square's Mobile Payments SDK at launch, as Square requires. The application ID comes
// from --dart-define=SQUARE_APPLICATION_ID (see app/build.gradle.kts).
class MainApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        val applicationId = getString(R.string.square_application_id)
        if (applicationId.isBlank()) {
            Log.e("UrbanPay", "SQUARE_APPLICATION_ID was not set at build time; Tap to Pay is off.")
            return
        }
        MobilePaymentsSdk.initialize(applicationId, this)
    }
}
