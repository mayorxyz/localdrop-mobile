# LocalDrop Mobile (Expo Dev Build — Stage 2)

Native Android React Native + Kotlin Expo Module (`localdrop-native`) for LocalDrop manual-IP HTTP streaming on port `53318`.

## Exact commands to build and install the APK

### Option A: Local build with Android Studio / SDK (USB connected phone)
```bash
cd mobile
npm install
npx expo prebuild --platform android
npx expo run:android
```

To build a standalone installable debug APK without running the Metro dev server:
```bash
cd mobile/android
./gradlew assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

### Option B: EAS Cloud Build (no local Android SDK required)
```bash
cd mobile
npm install
npm install -g eas-cli
eas login
eas build --profile development --platform android
# Download and install the APK onto your phone, then launch Metro for dev client:
npx expo start --dev-client
```

For an internal standalone APK (bundled JS, no Metro needed):
```bash
eas build --profile preview --platform android
```

## Replacing `src/shared` with your desktop `shared/` folder
Copy your desktop project's `shared/` files into both:
- `src/shared/` (web preview)
- `mobile/src/shared/` (Expo dev build)

## Security safeguards implemented in Stage 2
- Cryptographically random session IDs and 256-bit tokens (`SecureRandom`), compared with constant-time `MessageDigest.isEqual`.
- Every transfer requires explicit recipient Accept/Decline before a session token is issued.
- Filenames are sanitized (no path traversal, control characters, or leading dots) and verified against the canonical save directory boundary.
- Existing files are never overwritten (`file (1).ext`, `file (2).ext`).
- Free storage checked with `StatFs` (50 MB safety buffer) before accepting.
- Streaming 256 KB buffered reads/writes with `Content-Range` resume support — file bytes never enter JavaScript.
- Note: `usesCleartextTraffic: true` is enabled for Stage 2 local Wi-Fi testing only; Stage 6 replaces this with HTTPS and PIN pairing.
