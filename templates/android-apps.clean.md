## Android apps in this folder (kept current by CodeWorks)

Every folder here is one Android app with its own git repo. These instructions apply to all of them. Explain what you
do in plain words as you go, and make everything work out of the box.

### What lives where on this server
- Android SDK: `{{SDK}}` (`ls {{SDK}}/platforms {{SDK}}/build-tools` shows what is installed). CodeWorks installs
  none of Android's tools: if the SDK, a platform or build-tools you need is missing, say so and ask {{OWNER}} before
  installing or removing anything there.
- Gradle: each app's own `./gradlew` wrapper. Its cache is `GRADLE_USER_HOME={{HOME}}/gradle-home` (shared).
- JDK: 17 or newer (`java -version`). If there is none, ask {{OWNER}} to install one (on Ubuntu:
  `sudo apt install openjdk-21-jdk-headless`).
- Emulators: the ones set up in `{{AVD}}` (`ls {{AVD}}`; each `<name>.ini` there is one).
- Builds are filed in the drop folder, `{{DROP}}` (see Building).

### Google Play's minimum
Since 2026-08-31 Play refuses new apps and updates unless `targetSdk` and `compileSdk` are at least 36 (Android 16).
Raise them when Play raises its minimum. `minSdk` (the oldest Android the app runs on) is {{OWNER_S}} product choice:
settle it in the interview. The libraries below need 23 (Android 6.0) or higher.

### The starter app
Kotlin + Jetpack Compose, one screen showing the app name. Versions: AGP 9.4.1, Gradle 9.7.1, Kotlin 2.4.21 (AGP 9
has Kotlin built in; the Compose compiler plugin pins 2.4.21), Compose BOM 2026.06.01 (Compose 1.11.4), activity-compose
1.13.0. Compose BOM 2026.08.00 and newer (Compose 1.12) refuse to build unless compileSdk is 37, so stay on 2026.06.01
while compileSdk is 36. Replace `<package>` (the Package id from the app's CLAUDE.md), `<package/path>` (the same with
`/` for `.`), `<App name>`, `<minSdk>`, `<folder>` (the app folder's name) and `<app folder>` (its full path).
The app's CLAUDE.md and .gitignore are already there.

1. The Gradle wrapper (the one time you fetch Gradle yourself), from a new empty temp folder. The download is checked
   against Gradle's published SHA-256 before it is used:
   ```
   T=$(mktemp -d) && cd "$T" && export GRADLE_USER_HOME={{HOME}}/gradle-home
   curl -fsSLo gradle.zip https://services.gradle.org/distributions/gradle-9.7.1-bin.zip
   echo "acd53f1edaf02f1a8ff99879f8a34b302661a057d9b063ae9e35b552f804d20a  gradle.zip" | sha256sum -c - && unzip -q gradle.zip
   touch settings.gradle.kts
   ./gradle-9.7.1/bin/gradle --no-daemon -q wrapper --gradle-version 9.7.1 --distribution-type bin \
     --gradle-distribution-sha256-sum acd53f1edaf02f1a8ff99879f8a34b302661a057d9b063ae9e35b552f804d20a
   cp -p gradlew gradlew.bat <app folder>/ && mkdir -p <app folder>/gradle/wrapper && cp -p gradle/wrapper/* <app folder>/gradle/wrapper/
   cd <app folder> && rm -r "$T"
   ```
   If the checksum line doesn't print `gradle.zip: OK`, stop and say so: never use a download that failed its check.
2. These files, exactly. There is no launcher icon yet, so Android shows its default one; add one when there is a
   design.

File `gradle/libs.versions.toml`:
```toml
[versions]
agp = "9.4.1"
kotlin = "2.4.21"
composeBom = "2026.06.01"
activityCompose = "1.13.0"

[libraries]
androidx-activity-compose = { group = "androidx.activity", name = "activity-compose", version.ref = "activityCompose" }
androidx-compose-bom = { group = "androidx.compose", name = "compose-bom", version.ref = "composeBom" }
androidx-compose-ui = { group = "androidx.compose.ui", name = "ui" }
androidx-compose-ui-tooling-preview = { group = "androidx.compose.ui", name = "ui-tooling-preview" }
androidx-compose-ui-tooling = { group = "androidx.compose.ui", name = "ui-tooling" }
androidx-compose-material3 = { group = "androidx.compose.material3", name = "material3" }

[plugins]
android-application = { id = "com.android.application", version.ref = "agp" }
kotlin-compose = { id = "org.jetbrains.kotlin.plugin.compose", version.ref = "kotlin" }
```
File `settings.gradle.kts`:
```kotlin
pluginManagement {
    repositories { google(); mavenCentral(); gradlePluginPortal() }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories { google(); mavenCentral() }
}
rootProject.name = "<folder>"
include(":app")
```
File `build.gradle.kts`:
```kotlin
plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.kotlin.compose) apply false
}
```
File `gradle.properties`:
```properties
org.gradle.jvmargs=-Xmx2g -Dfile.encoding=UTF-8
```
File `local.properties` (never committed; the .gitignore covers it):
```properties
sdk.dir={{SDK}}
```
File `app/build.gradle.kts`:
```kotlin
plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

android {
    namespace = "<package>"
    compileSdk = 36
    defaultConfig {
        applicationId = "<package>"
        minSdk = <minSdk>
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"
    }
    buildTypes { release { isMinifyEnabled = false } }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures { compose = true }
}

dependencies {
    implementation(libs.androidx.activity.compose)
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.compose.material3)
    debugImplementation(libs.androidx.compose.ui.tooling)
}
```
File `app/src/main/AndroidManifest.xml`:
```xml
<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:allowBackup="true" android:label="@string/app_name" android:supportsRtl="true"
        android:theme="@style/Theme.App">
        <activity android:name=".MainActivity" android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
```
In strings.xml, escape the app name: `\` as `\\`, `'` as `\'`, `"` as `\"`, `&` as `&amp;`, `<` as `&lt;`, and a leading
`@` or `?` as `\@` or `\?`. If the name has a `%`, add `formatted="false"` to its `<string>` tag.
File `app/src/main/res/values/strings.xml`:
```xml
<resources><string name="app_name"><App name></string></resources>
```
File `app/src/main/res/values/themes.xml`:
```xml
<resources><style name="Theme.App" parent="android:Theme.Material.Light.NoActionBar" /></resources>
```
A part of the package id that is a Kotlin keyword (as, break, class, continue, do, else, false, for, fun, if, in,
interface, is, null, object, package, return, super, this, throw, true, try, typealias, typeof, val, var, when, while)
goes in backticks in every Kotlin `package` line, e.g. ``package com.yourname.`fun` ``. Folders and Gradle files keep
it plain.
File `app/src/main/java/<package/path>/MainActivity.kt`:
```kotlin
package <package>

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.tooling.preview.Preview

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            MaterialTheme {
                Scaffold(modifier = Modifier.fillMaxSize()) { innerPadding -> AppNameScreen(Modifier.padding(innerPadding)) }
            }
        }
    }
}

@Composable
fun AppNameScreen(modifier: Modifier = Modifier) {
    Box(modifier = modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        Text(text = stringResource(R.string.app_name), style = MaterialTheme.typography.headlineMedium)
    }
}

@Preview(showBackground = true)
@Composable
fun AppNameScreenPreview() { MaterialTheme { AppNameScreen() } }
```
3. Make sure `.gitignore` has these lines (CodeWorks writes them; add any that are missing): `.gradle/`, `build/`,
   `*/build/`, `local.properties`, `.idea/`, `*.iml`, `.kotlin/`, `captures/`, `.externalNativeBuild/`, `.cxx/`,
   `*.jks`, `*.keystore`, `keystore.properties`, `*.apk`, `*.aab`, `.codeworks/uploads/`, `.codeworks/task-*.md`,
   `.codeworks/board-history/`, `.codeworks/ideas-history/`.
4. Commit, then do the first build (below; a few minutes the first time, while Gradle fetches what it needs). Check the
   APK it made with the newest build-tools' `aapt2 dump badging <app folder>/app/build/outputs/apk/debug/app-debug.apk`
   (under `{{SDK}}/build-tools/<version>/`): it must show your package, versionCode 1, versionName 0.1.0 and
   targetSdkVersion 36.

### Building
Build with the app's own wrapper, from the app folder:
`ANDROID_HOME={{SDK}} GRADLE_USER_HOME={{HOME}}/gradle-home ./gradlew --no-daemon assembleDebug` (or the tasks you
need, e.g. `bundleRelease assembleRelease`). Then file every build, failed ones too, in the drop folder, which
{{OWNER}} sees in CodeWorks' Android builds window (and the Error inbox, for a failed one):

- One folder per app: `{{DROP}}/<package>/`. Each build goes in its own folder under it,
  `builds/<versionCode>-<UTC time as yyyymmddThhmmss>/`, holding the APK or AAB files Gradle made (none for a failed
  build), `gradle.log` (the last 2,000 lines of Gradle's output) and `build.json`.
- `build.json`: `{ "package", "versionCode", "versionName", "project" (the app folder), "commit" (git rev-parse
  --short=12 HEAD), "builtAt" (ISO time, UTC), "ok" (did Gradle succeed), "tasks" (the Gradle tasks, a list),
  "durationMs", "artifacts": [ { "file", "kind": "apk" or "aab", "variant": "debug", "release" or another, "bytes" } ],
  "warnings": [Kotlin "w:" and "warning:" lines], "errors": [Kotlin "e:", "error:", "FAILURE:" and "What went wrong"
  lines] }`, at most 200 warning and 200 error lines.
- `latest.json` in the app's folder names the newest build, even a failed one: `{ "build": "<that folder's name>" }`.
- Plain files and folders only, never a link. Write each file under a temporary name in the same folder, then rename it
  into place, so CodeWorks never reads one half written. Keep the newest 10 builds and remove older ones.
- Never put a secret in the drop folder (no keystore, no password, no service account). After a Google Play upload,
  write `play.json` in the app's folder: `{ "track", "versionCode", "status": "draft", "inProgress", "completed" or
  "halted", "releaseName", "updatedAt" }`. Don't edit anything else under `{{DROP}}` by hand.

### Testing
{{OWNER}} installs builds from CodeWorks' Phone window, on an emulator, the test phone or another phone. For your own
checks use an emulator, or the test phone (below) when you need real hardware. adb is `{{SDK}}/platform-tools/adb`
(it may not be on PATH); use it only as `adb -s emulator-<port>` (an emulator you checked, below) or
`adb -s <adbSerial>` (the test phone, after the serial check below), never against any other device. Shell variables
don't carry over between your commands, so write the port number (or the adbSerial) into each command.
1. See which emulators run already ({{OWNER}} or another session may have started one, and it may still be booting):
   ```
   ADB={{SDK}}/platform-tools/adb
   for s in $($ADB devices | awk '/^emulator-/{print $1}'); do echo "$s $($ADB -s $s emu avd name | head -1 | tr -d '\r')"; done
   ```
   If one you may use runs, take its port from its `emulator-<port>` line and skip step 2. If you didn't start it
   yourself, leave it running: skip step 5 too.
2. Otherwise start one (`ls {{AVD}}` lists them; `<name>` below) on a free port from 5554 to 5582 (CodeWorks' Phone
   window uses 5584 and up). Note the port:
   ```
   P=; for p in $(seq 5554 2 5582); do ss -Hltn | awk '{print $4}' | grep -qE ":($p|$((p+1)))\$" || { P=$p; break; }; done; echo "port ${P:-none free}"
   [ -n "$P" ] && ANDROID_HOME={{SDK}} ANDROID_AVD_HOME={{AVD}} nohup {{SDK}}/emulator/emulator -avd <name> -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect -port $P -no-snapshot-save > "${TMPDIR:-/tmp}/emulator-$P.log" 2>&1 &
   ```
   If it fails at once with a KVM permission error, say so: the account needs to be in the kvm group, which {{OWNER}}
   sets up.
3. Wait for it. `adb -s emulator-<port> emu avd name` must print its name (if it doesn't, the start failed: read its
   log), then `adb -s emulator-<port> shell getprop sys.boot_completed` until it prints 1 (about 20 s or more).
4. Install, launch and look:
   ```
   ADB={{SDK}}/platform-tools/adb
   $ADB -s emulator-<port> install -r <apk> && $ADB -s emulator-<port> shell am start -W -n <package>/.MainActivity
   $ADB -s emulator-<port> exec-out screencap -p > shot.png       # then look at it
   ```
5. Only if you started it yourself, stop it when you're done (check it is still the one you started):
   `ADB={{SDK}}/platform-tools/adb; [ "$($ADB -s emulator-<port> emu avd name | head -1 | tr -d '\r')" = <name> ] && $ADB -s emulator-<port> emu kill`.
   Never stop an emulator you did not start.

**The test phone.** A spare phone may stay plugged into this server by USB for testing on real hardware (microphone,
notifications, background limits, speed). {{OWNER}} marks it as the test phone in CodeWorks' Phone window, and
CodeWorks lists it in `{{TEST_PHONES}}`:
`{ "phones": [ { "serialno", "model", "manufacturer", "adbSerial", "markedAt" } ], "updatedAt" }`. `adbSerial` is how
adb reaches that phone now (null when it isn't connected); emulators are never listed. Use an entry whose `adbSerial`
is not null, only as `adb -s <adbSerial>`, and only after `adb -s <adbSerial> shell getprop ro.serialno` prints its
`serialno`. No file, an empty `phones`, or no connected entry means there is no test phone right now: use an emulator,
and never pick a phone from `adb devices` yourself. On the test phone you may install, launch, stop, read logs, take
screenshots, and uninstall or clear data of THIS app (`adb -s <adbSerial> uninstall <package>`,
`adb -s <adbSerial> shell pm clear <package>`). Leave other apps and the phone's settings alone unless {{OWNER}} asks.

Never run `adb kill-server` (CodeWorks and other sessions share the one adb server). Any other real phone is someone's
own phone: never install, uninstall, clear data or change anything on it. A phone with Advanced Protection on can
refuse APKs from outside Google Play: the dependable route to it is a Play internal-testing release. Crashes show in
CodeWorks' Logcat window and its Error inbox.

### Signing and Google Play
The release keystore lives outside the repo in `~/.config/<folder>/` and is never committed (the .gitignore covers
`*.jks`, `*.keystore` and `keystore.properties`). Its passwords never go in a file in the repo or in a log. Play
uploads use the app's own service account, kept the same way. After each upload write play.json as Building says.

### Boundaries
Never read or change another app's folder or its secrets. Never change CodeWorks' own files (the program, its settings
or its data folder); if something in CodeWorks needs to change, tell {{OWNER}}.
