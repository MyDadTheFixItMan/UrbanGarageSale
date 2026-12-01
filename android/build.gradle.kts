allprojects {
    repositories {
        google()
        mavenCentral()
        // Square's Mobile Payments SDK (Tap to Pay on Android).
        maven { url = uri("https://sdk.squareup.com/public/android/") }
    }
    // Square's SDK uses full protobuf (protobuf-java 3.25), Firestore uses protobuf-javalite 4.x,
    // and both contain the same classes, so the build fails with duplicate classes
    // (github.com/square/mobile-payments-sdk-flutter/issues/13, open). protobuf-java 4.x runs both
    // lite code (Firestore) and 3.x full code (Square, via GeneratedMessageV3), so use only that.
    // Must be checked on a real phone: Firestore reads and a sandbox payment.
    configurations.configureEach {
        exclude(group = "com.google.protobuf", module = "protobuf-javalite")
        resolutionStrategy.force("com.google.protobuf:protobuf-java:4.36.1")
    }
}

val newBuildDir: Directory =
    rootProject.layout.buildDirectory
        .dir("../../build")
        .get()
rootProject.layout.buildDirectory.value(newBuildDir)

subprojects {
    val newSubprojectBuildDir: Directory = newBuildDir.dir(project.name)
    project.layout.buildDirectory.value(newSubprojectBuildDir)
}
subprojects {
    project.evaluationDependsOn(":app")
}

tasks.register<Delete>("clean") {
    delete(rootProject.layout.buildDirectory)
}
