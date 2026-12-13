# Preserve Capacitor bridge, plugins, and JavaScript interfaces under R8 release shrinking
-keep class com.getcapacitor.** { *; }
-keep class com.capacitorjs.** { *; }
-keep class com.getcapacitor.community.** { *; }
-keep class com.jagdambagarments.app.** { *; }

-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keepclassmembers class * {
    @com.getcapacitor.PluginMethod <methods>;
}
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

-dontwarn org.apache.cordova.**
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod
