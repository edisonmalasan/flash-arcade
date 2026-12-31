# Flash Arcade Android (`FlashArcade.apk`) & HARMAN AIR Companion Packager

This directory holds the native Android Gradle shell (`apps/android/android/`) and the optional HARMAN Adobe AIR 51.1 Android companion packager (`apps/android/air-packager/`).

Per **ADR 0003**, no `.apk`, `.swf`, `.air`, `.keystore`, `.jks`, or `.jar` binaries are committed to Git.

## Building `FlashArcade.apk` (CI / Local Linux)

1. Install workspace dependencies and build the shared package + Android web bundle:
   ```bash
   pnpm install
   pnpm --filter @flash-arcade/shared build
   pnpm --filter @flash-arcade/android build
   ```
2. Install Capacitor 6 dependencies in a clean build step (or CI workspace) and sync web assets into `android/`:
   ```bash
   cd apps/android
   pnpm add @capacitor/core@6 @capacitor/android@6 @capacitor/cli@6 --no-frozen-lockfile
   npx cap sync android
   ```
3. Build the release APK with Gradle (JDK 17 + Android SDK 35):
   ```bash
   cd android
   gradle assembleRelease
   ```
   To sign the release build automatically, export these environment variables:
   - `ANDROID_KEYSTORE_PATH`
   - `ANDROID_KEYSTORE_PASSWORD`
   - `ANDROID_KEY_ALIAS`
   - `ANDROID_KEY_PASSWORD`

The built APK is written to `apps/android/android/app/build/outputs/apk/release/`.

## Building Optional HARMAN Adobe AIR 51.1 Companion APKs

Titles backed by Adobe AIR 51.1 (`ninja-saga` and `backyard-monsters`) launch via dedicated companion APKs:

| Title | Package ID | Descriptor |
|---|---|---|
| Ninja Saga | `org.flasharcade.air.ninjasaga` | `ninja-saga-app.xml` |
| Backyard Monsters | `org.flasharcade.air.bym` | `backyard-monsters-app.xml` |

### Dry-Run Verification (no AIR SDK required)

```bash
node apps/android/air-packager/package-air-android.mjs --title ninja-saga --dry-run
node apps/android/air-packager/package-air-android.mjs --title backyard-monsters --dry-run
```

### Real Build (requires HARMAN AIR SDK 51.1 & user-supplied SWF bundle)

```bash
node apps/android/air-packager/package-air-android.mjs \
  --title ninja-saga \
  --swf-dir /path/to/external-ninja-saga-swf \
  --air-sdk /path/to/AIRSDK_Linux \
  --keystore /path/to/release.p12 \
  --storepass "$AIR_KEYSTORE_PASSWORD" \
  --out /path/to/out/flash-arcade-ninja-saga.apk
```

The script invokes `adt -package -target apk-captive-runtime` and outputs both the `.apk` and a matching `.apk.sha256` file whose digest can be exposed from your Hub's `/api/config/public` endpoint.

## Android Playability Matrix

Android supports 12 of the [13 playable Titles](../../../docs/title-catalog.md). Only the two AIR games need this packager.

| Runtime | Title slugs |
| --- | --- |
| In-App Ruffle WebView | `empires-and-allies`, `social-empires`, `social-wars`, `pet-society`, `restaurant-city`, `millionaire-city`, `wild-ones` |
| Native HTML5 WebView | `car-town`, `tetris-battle`, `neon-nights-club` |
| HARMAN Adobe AIR companion | `ninja-saga`, `backyard-monsters` |
| PC Desktop Only | `farmville` |
